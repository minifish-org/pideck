import { lstatSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, normalize } from "node:path";

const spillName = /^pi-output-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.log$/i;
const spillDirectory = /^tmp-[a-z0-9]{6}$/i;

function legacySpillPath(path: string): boolean {
  if (!isAbsolute(path) || path !== normalize(path) || !spillName.test(basename(path))
      || !spillDirectory.test(basename(dirname(path)))) return false;
  try {
    return realpathSync(dirname(dirname(path))) === realpathSync(tmpdir());
  } catch {
    return false;
  }
}

export function removeLegacySpills(paths: readonly string[]): void {
  for (const path of paths) {
    if (!legacySpillPath(path)) continue;
    const directory = dirname(path);
    try {
      const owner = process.getuid?.();
      const parent = lstatSync(directory);
      if (!parent.isDirectory() || (owner !== undefined && parent.uid !== owner)) continue;
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (file && (!file.isFile() || (owner !== undefined && file.uid !== owner))) continue;
      if (file) unlinkSync(path);
      rmdirSync(directory);
    } catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
}
