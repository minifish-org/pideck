import type { FileDiffMetadata } from "@pierre/diffs";

export function diffContainsLine(files: FileDiffMetadata[], line: number, endLine = line) {
  return files.some(file => file.hunks.some(hunk => line >= hunk.additionStart
    && endLine >= line && endLine < hunk.additionStart + hunk.additionCount));
}

export function fileLineCount(contents: string) {
  if (!contents) return 0;
  let count = 0;
  for (let at = 0; at < contents.length;) {
    count++;
    const end = contents.indexOf("\n", at);
    if (end < 0) break;
    at = end + 1;
  }
  return count;
}
