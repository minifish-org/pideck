import type { FileLocation } from "./api";

// Accept editor-style :line and references pasted from Copy reference.
export function fileQuery(input: string): FileLocation {
  const value = input.trim().replace(/^@/, "");
  const suffix = /(?:#L|:)([1-9]\d{0,8})(?:-L?([1-9]\d{0,8}))?$/i.exec(value);
  const line = Number(suffix?.[1]);
  const endLine = Number(suffix?.[2] ?? line);
  const range = suffix && suffix.index > 0 && endLine >= line;
  const raw = range ? value.slice(0, suffix.index) : value;
  const path = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/\\(["\\])/g, "$1") : raw.replace(/^(?:\.\/)+/, "");
  return range ? { path, line, ...(endLine > line ? { endLine } : {}) } : { path };
}

export function searchablePath(path: string) {
  return path.length > 0 && path.length <= 4096 && !/[\\\x00-\x1f\x7f\ufffd]/.test(path) && !/^[a-z]:/i.test(path)
    && !path.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git"
      || /^provider-credentials\.json(?:\.|$)/i.test(part));
}

export function fileReference({ path, line, endLine }: FileLocation) {
  const display = /^[\p{L}\p{M}\p{N}_./@+-]+$/u.test(path) ? path : JSON.stringify(path);
  return "@" + display + (line ? "#L" + line + (endLine && endLine > line ? "-L" + endLine : "") : "");
}

export function literalPattern(query: string, matchCase: boolean, global = false) {
  // Keep offsets in the original string even when lowercasing changes length.
  return new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"), (matchCase ? "u" : "iu") + (global ? "g" : ""));
}
