import type { FileLocation } from '../shared/api';
import { fileReference, searchablePath } from '../shared/file-location';
import { draftTextLimit } from '../ui/draft';

export function mentionAt(value: string, start: number, end: number) {
  if (start !== end || start < value.length && !/\s/u.test(value[start]!)) return;
  const before = value.slice(Math.max(0, start - 242), start);
  const match = /(?:^|\s)@([^\s@"\\]{0,240})$/u.exec(before);
  if (!match || match[1].startsWith('/') || match[1].split('/').includes('..')) return;
  return { start: start - match[1].length - 1, end, query: match[1] };
}

export function insertAt(value: string, start: number, end: number, locations?: FileLocation[]) {
  const left = value.slice(0, start);
  const right = value.slice(end);
  const prefix = left && !/\s$/u.test(left) ? ' ' : '';
  const suffix = (locations || right) && !/^\s/u.test(right) ? ' ' : '';
  const token = prefix + (locations ? locations.map(fileReference).join(' ') : '@');
  const replacement = token + suffix;
  if (value.length - (end - start) + replacement.length > draftTextLimit(value)) return;
  const space = locations && (suffix || right.startsWith(' ')) ? 1 : 0;
  return { text: left + replacement + right, caret: start + token.length + space };
}

// Parse only explicit, project-relative tokens. Leave ordinary user text
// (including before/after whitespace) untouched for display and copying.
export function messageReferences(text: string) {
  const parts: (string | { label: string; location: FileLocation })[] = [];
  const pattern = /(?<!\S)@("(?:[^"\\\r\n]|\\["\\])*"|[\p{L}\p{M}\p{N}_./@+-]+)(?:#L([1-9]\d{0,8})(?:-L([1-9]\d{0,8}))?)?(?!\S)/gu;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    if (parts.length >= 200) break;
    const [label, raw, first, last] = match;
    if (raw.length > 8194) continue;
    const path: string = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(["\\])/g, '$1') : raw;
    const line = Number(first);
    const endLine = Number(last);
    if (!searchablePath(path) || endLine < line) continue;
    if (match.index > cursor) parts.push(text.slice(cursor, match.index));
    parts.push({ label, location: { path, ...(first ? { line } : {}), ...(endLine > line ? { endLine } : {}) } });
    cursor = match.index + label.length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}
