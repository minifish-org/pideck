import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { searchProject } from "../src/host/search.js";
import { validPayload } from "../src/main/validation.js";

const files = (query: string) => ({ mode: "files" as const, query, matchCase: false });
const code = (query: string, pathFilter = "") => ({ mode: "code" as const, query, matchCase: false, pathFilter });

test("search commands validate scope, query limits, mode and reveal ownership references", () => {
  const scope = { projectId: randomUUID(), requestId: randomUUID() };
  const chat = { ...scope, mode: "chat", query: "", matchCase: false, sessionId: randomUUID() };
  assert.ok(validPayload("search:query", { ...scope, ...files("") }));
  assert.ok(validPayload("search:query", { ...scope, ...code(".*") }));
  assert.ok(validPayload("search:query", { ...scope, ...code(".*"), changedOnly: true }));
  assert.ok(!validPayload("search:query", { ...scope, ...files(""), changedOnly: "true" }));
  assert.ok(!validPayload("search:query", { ...chat, changedOnly: true }));
  assert.ok(validPayload("search:query", chat));
  for (const change of [{ query: "a\nb" }, { query: "a\0" }, { query: "q".repeat(241) }, { mode: "shell" },
    { sessionId: undefined }, { projectId: "" }, { requestId: -1 }, { matchCase: "yes" }]) {
    assert.ok(!validPayload("search:query", { ...chat, ...change }));
  }
  assert.ok(!validPayload("search:query", { ...scope, ...code("   ") }));
  assert.ok(!validPayload("search:query", { ...scope, ...code("x", "x".repeat(241)) }));
  assert.ok(!validPayload("search:query", { ...scope, ...code("x", "a\nb") }));
  assert.ok(validPayload("search:cancel", scope));
  assert.ok(!validPayload("search:cancel", { ...scope, requestId: 1 }));
  const reveal = { projectId: scope.projectId, sessionId: chat.sessionId, subscriptionId: randomUUID(), entryId: 1 };
  assert.ok(validPayload("chat:reveal", reveal));
  assert.ok(!validPayload("chat:reveal", { ...reveal, entryId: 0 }));
  assert.ok(!validPayload("chat:reveal", { ...reveal, subscriptionId: "invalid" }));
});

test("ranked names and literal code stay within a nested worktree, honoring untracked, deleted and ignored paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "pideck-search-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "test project");
  const run = (input: ReturnType<typeof code | typeof files>) => searchProject(dir, input, new AbortController().signal);
  await mkdir(join(dir, "src"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: root });
  await writeFile(join(root, "outside.ts"), "needle");
  await writeFile(join(dir, ".gitignore"), "*.log\n");
  await writeFile(join(dir, "src", "ReviewPanel.tsx"), "before\r\nconst code = 'Needle.*';\r\nneedle\n");
  await writeFile(join(dir, "stale"), "needle");
  execFileSync("git", ["add", "."], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Pideck Test", "-c", "commit.gpgsign=false",
    "commit", "-qm", "fixture"], { cwd: root });
  await rm(join(dir, "stale"));
  await writeFile(join(dir, "untracked 词.ts"), "x".repeat(3000) + "needle");
  await writeFile(join(dir, "private.log"), "needle");
  await mkdir(join(dir, "rv"));
  await writeFile(join(dir, "rv", "p"), "");
  await writeFile(join(dir, "provider-credentials.json"), "needle");
  await writeFile(join(dir, "binary"), "needle\0");
  await writeFile(join(dir, "big"), "needle" + "a".repeat(1024 * 1024));
  if (process.platform !== "win32") await symlink(join(root, "outside.ts"), join(dir, "leak"));
  const path = "src/ReviewPanel.tsx";
  assert.deepEqual((await run(files("rvp:2-3"))).items[0], { path, line: 2, endLine: 3 });
  assert.deepEqual((await run(files("ＲＥＶＩＥＷ#L2"))).items, [{ path, line: 2 }]);
  assert.deepEqual((await run(files("词 track"))).items, [{ path: "untracked 词.ts" }]);
  assert.deepEqual((await run(files('@"untracked 词.ts"#L1'))).items, [{ path: "untracked 词.ts", line: 1 }]);
  assert.deepEqual((await run(code("needle.*"))).items, [{ path, line: 2, excerpt: "const code = 'Needle.*';" }]);
  const result = await run(code("needle"));
  assert.equal(result.items.length, 3);
  assert.ok(result.skipped! >= 3);
  assert.ok(result.items.every(hit => hit.excerpt!.length < 180 && /needle/i.test(hit.excerpt!)));
  assert.deepEqual((await run({ ...code("needle", "SRC/"), matchCase: true })).items, [{ path, line: 3, excerpt: "needle" }]);
  const changedOnly = await searchProject(dir, { ...code("needle"), changedOnly: true }, new AbortController().signal);
  assert.deepEqual(changedOnly.items.map(hit => 'path' in hit && hit.path), ["untracked 词.ts"]);
  await writeFile(join(dir, path), "changed here\n");
  const changedPath = await searchProject(dir, { ...files("rvp"), changedOnly: true }, new AbortController().signal);
  assert.deepEqual(changedPath.items, [{ path }, { path: "rv/p" }]);
});

test("plain folders exclude private and generated trees, cap common results and stop cancelled reads", async t => {
  const root = await mkdtemp(join(tmpdir(), "pideck-search-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of [".hidden", "node_modules", "src", "nested"]) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, "test.txt"), "match\n".repeat(100));
  }
  await mkdir(join(root, "nested", ".git"));
  const { signal } = new AbortController();
  assert.deepEqual((await searchProject(root, files(""), signal)).items, [{ path: "src/test.txt" }]);
  const result = await searchProject(root, code("match"), signal);
  assert.equal(result.limited, true);
  assert.equal(result.items.length, 80);
  await assert.rejects(searchProject(root, code("match"), AbortSignal.abort()), { name: "AbortError" });
  const controller = new AbortController();
  const reading = searchProject(root, code("match"), controller.signal);
  controller.abort(new Error("New query"));
  await assert.rejects(reading, /New query/);
});

test("large text yields one result per matching line and preserves line numbers and literal punctuation", async t => {
  const root = await mkdtemp(join(tmpdir(), "pideck-lines-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = "long.ts";
  const contents = "a.*b a.*b\r\n" + "\n".repeat(400_000) + "a.*b".repeat(100_000) + "\r\nno wildcard a+b\nA.*B";
  await writeFile(join(root, path), contents);
  const result = await searchProject(root, code("a.*b"), new AbortController().signal);
  assert.deepEqual(result.items.map(hit => "line" in hit && hit.line), [1, 400_002, 400_004]);
  assert.equal(result.items[0]!.excerpt, "a.*b a.*b");
  assert.ok(result.items[1]!.excerpt!.length < 180);
  assert.equal(result.items[2]!.excerpt, "A.*B");
});
