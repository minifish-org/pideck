import type { Stats } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/chord/context";
import type { Conversation } from "@earendil-works/pi-durable";
import type { FileHit, MessageHit, SearchQuery, SearchResults } from "../shared/api.js";
import { fileQuery, literalPattern, searchablePath } from "../shared/file-location.js";
import { inputEntryKind } from "./chat-view.js";
import { filePreviewLimit, readMessageFile } from "./message-links.js";
import { listChanges, projectPaths } from "./review.js";

const resultLimit = 80;
const pathLimit = 6_000;
const byteLimit = 64 * 1024 * 1024;
const plainFolderExclusions = new Set(["node_modules", "dist", "build", "target", "coverage", "__pycache__"]);

// No Git index is available for a plain folder. Avoid following directory
// links, entering embedded repositories or crawling dependency/build trees.
async function plainPaths(root: string, signal: AbortSignal) {
  const paths: string[] = [];
  const pending = [""];
  let visited = 0;
  let skipped = 0;
  while (pending.length) {
    signal.throwIfAborted();
    const folder = pending.pop()!;
    const full = join(root, folder);
    try {
      if (folder && (await realpath(full) !== full || await lstat(join(full, ".git")).catch(error => {
        if (error.code !== "ENOENT") throw error;
      }))) continue;
      const dir = await opendir(full);
      for await (const entry of dir) {
        signal.throwIfAborted();
        if (++visited > 30_000) return { paths, limited: true, skipped };
        if (entry.name.startsWith(".")) continue;
        const path = folder ? folder + "/" + entry.name : entry.name;
        if (entry.isFile()) paths.push(path);
        else if (entry.isDirectory() && !plainFolderExclusions.has(entry.name)) pending.push(path);
      }
    } catch (cause) {
      signal.throwIfAborted();
      if (!folder || !["EACCES", "ENOENT", "ENOTDIR", "EPERM"].includes((cause as NodeJS.ErrnoException).code ?? "")) throw cause;
      skipped++;
    }
  }
  return { paths, limited: false, skipped };
}

// Prefer exact paths, then basenames, then path terms. As a last resort
// match a compact subsequence such as "rvp" in "ReviewPanel.tsx".
function pathRank(path: string, terms: string[], query: string) {
  if (!query) return 0;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (path === query) return 0;
  if (name === query) return 1;
  if (name.startsWith(query)) return 2;
  if (name.includes(query)) return 3;
  if (path.includes(query)) return 4;
  if (terms.every(term => path.includes(term))) return 5;
  if (terms.length > 1) return Infinity;
  function subsequence(value: string) {
    let index = 0;
    for (const ch of query) {
      index = value.indexOf(ch, index);
      if (index < 0) return Infinity;
      index += ch.length;
    }
    return (value.startsWith(query[0]!) ? 0 : 0.5) + index / (value.length + 1) * 0.4;
  }
  const score = subsequence(name);
  return Number.isFinite(score) ? 6 + score : 7 + subsequence(path);
}

function excerpt(text: string, start: number, length: number) {
  const left = Math.max(0, start - 52);
  const right = Math.min(text.length, left + Math.max(170, length + 80));
  return (left ? "…" : "") + text.slice(left, right).replace(/[\r\n\t]/g, " ").trim() + (right < text.length ? "…" : "");
}

// Advance to the next matching line without splitting a whole file or
// collecting every occurrence on a very long generated line.
function addLines(items: FileHit[], path: string, contents: string, pattern: RegExp) {
  pattern.lastIndex = 0;
  let line = 1;
  let start = 0;
  for (let match; (match = pattern.exec(contents));) {
    let end = contents.indexOf("\n", start);
    while (end !== -1 && end < match.index) {
      line++;
      start = end + 1;
      end = contents.indexOf("\n", start);
    }
    const text = contents.slice(start, end === -1 ? undefined : end);
    items.push({ path, line, excerpt: excerpt(text, match.index - start, match[0].length) });
    if (end === -1 || items.length > resultLimit) break;
    pattern.lastIndex = start = end + 1;
    line++;
  }
}

export async function searchProject(directory: string, input: Exclude<SearchQuery, { mode: "chat" }>,
  signal: AbortSignal): Promise<SearchResults> {
  signal.throwIfAborted();
  const root = await realpath(directory);
  const gitPaths = input.changedOnly ? (await listChanges(root, signal)).map(file => file.path) : await projectPaths(root, signal);
  const listing = gitPaths ? { paths: gitPaths, limited: false, skipped: 0 } : await plainPaths(root, signal);
  const { path: needle, ...location } = input.mode === "files" ? fileQuery(input.query) : { path: input.pathFilter.trim() };
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const filter = normalize(needle);
  const terms = filter.split(/\s+/);
  const ranked: { path: string; rank: number }[] = [];
  const sortPaths = () => ranked.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path));
  let limited = listing.limited;
  for (const [i, path] of listing.paths.entries()) {
    if (i % 2048 === 0) { await setImmediate(); signal.throwIfAborted(); }
    if (!searchablePath(path)) continue;
    const value = normalize(path);
    const rank = input.mode === "files" ? pathRank(value, terms, filter) : value.includes(filter) ? 0 : Infinity;
    if (Number.isFinite(rank)) ranked.push({ path, rank });
    if (ranked.length === 2 * pathLimit) {
      sortPaths().length = pathLimit;
      limited = true;
    }
  }
  sortPaths();
  const items: FileHit[] = [];
  const pattern = literalPattern(input.query, input.matchCase, true);
  let skipped = listing.skipped;
  let budget = byteLimit;
  // Check existence after ranking. Deleted index paths, symlinks, submodules
  // and special files must not crowd the best results out of the list.
  const batchSize = 12;
  for (let i = 0; i < ranked.length; i += batchSize) {
    signal.throwIfAborted();
    if (i >= pathLimit || budget <= 0) return { items, limited: true, skipped };
    const candidates = await Promise.all(ranked.slice(i, i + batchSize).map(async ({ path }) => {
      try {
        const full = join(root, path);
        const stat = await lstat(full);
        if (stat.isFile() && await realpath(full) === full) return { path, stat };
      } catch {
        signal.throwIfAborted();
      }
    }));
    signal.throwIfAborted();
    // Reserve bytes in result order, including binary or undecodable files.
    const paths: { path: string; stat: Stats }[] = [];
    for (const file of candidates) {
      if (!file) { skipped++; continue; }
      if (input.mode === "files") {
        items.push({ path: file.path, ...location });
        if (items.length > resultLimit) return { items: items.slice(0, resultLimit), limited: true, skipped };
        continue;
      }
      if (file.stat.size > filePreviewLimit) { skipped++; continue; }
      if (file.stat.size > budget) { budget = 0; limited = true; break; }
      budget -= file.stat.size;
      paths.push(file);
    }
    if (!paths.length) continue;
    // Use the same race-checked UTF-8 reader as the read-only preview.
    const batch = await Promise.all(paths.map(({ path, stat }) => readMessageFile(root, path, signal, stat).catch(() => {
      signal.throwIfAborted();
    })));
    signal.throwIfAborted();
    for (const file of batch) {
      if (!file || file.contents === null) { skipped++; continue; }
      addLines(items, file.path, file.contents, pattern);
      if (items.length > resultLimit) return { items: items.slice(0, resultLimit), limited: true, skipped };
    }
  }
  return { items, limited, skipped };
}

export async function searchConversation(conversation: Conversation, input: Extract<SearchQuery, { mode: "chat" }>,
  signal: AbortSignal): Promise<SearchResults> {
  signal.throwIfAborted();
  const scope = withCancel(BACKGROUND_CONTEXT);
  const cancel = () => scope.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  const pattern = literalPattern(input.query, input.matchCase);
  const items: MessageHit[] = [];
  let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
  try {
    // Read native pages, including the inherited portion of a fork. Never
    // index a transcript or return tool output, images or private thinking.
    for (let pageIndex = 0; pageIndex < 256; pageIndex++) {
      signal.throwIfAborted();
      const page = await conversation.entries({ order: "descending" }, 16, cursor, scope.context);
      for (const entry of page.items) {
        if (entry.kind !== "pi.user" && entry.kind !== inputEntryKind && entry.kind !== "pi.assistant") continue;
        for (let index = (entry.model?.length ?? 0) - 1; index >= 0; index--) {
          const message = entry.model![index]!;
          if (message.role !== "assistant" && message.role !== "user") continue;
          if (!input.query && message.role !== "user") continue;
          const text = typeof message.content === "string" ? message.content
            : message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n");
          const match = text && pattern.exec(text);
          if (!match) continue;
          if (items.length === resultLimit) return { items, limited: true };
          items.push({ messageId: entry.id + ":" + index, entryId: entry.id, role: message.role,
            timestamp: message.timestamp, excerpt: excerpt(text, match.index, match[0].length) });
        }
      }
      cursor = page.next;
      if (cursor === undefined) return { items };
      await setImmediate();
    }
    return { items, limited: true };
  } finally {
    signal.removeEventListener("abort", cancel);
    scope.cancel();
  }
}
