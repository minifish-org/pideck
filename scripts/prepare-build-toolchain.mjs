import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Remove with the override once upstream node-gyp has landed its Tar 8 migration.
// https://github.com/nodejs/node-gyp/pull/3396
const hash = text => createHash('sha256').update(text).digest('hex');

const original = 'f0a0017fec48692a8eb8922b6eaff8d12f4a4eb1af4e42f23efa3e8797dff2c3';
const expected = 'cacc489ea02e791954bd9f648913708097a5fe07520a123d0f6b9c1aea5301dd';
export function patchNodeGyp(sourcePath) {
  const source = readFileSync(sourcePath, 'utf8');
  const current = hash(source);
  if (current === expected) return;
  if (current !== original) throw new Error('Unexpected node-gyp header installer. Review the Tar 8 compatibility patch.');
  const patched = source.replace('promises: { pipeline }', 'promises: { pipeline, finished }').replace(
    `              tar.extract({
                strip: 1,
                cwd: tarExtractDir,
                filter: isValid,
                onwarn
              })`,
    `              async (source) => {
                await tar.extract({
                  input: source.iterator({ destroyOnReturn: false }),
                  strip: 1,
                  cwd: tarExtractDir,
                  filter: isValid,
                  onwarn
                })
                // Complete the checksum even if extraction ends before the response body.
                source.resume()
                await finished(source)
              }`,
  );
  if (hash(patched) !== expected) throw new Error('The node-gyp Tar 8 patch did not produce the reviewed installer.');
  writeFileSync(sourcePath, patched);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const require = createRequire(import.meta.url);
  const builder = createRequire(require.resolve('app-builder-lib'));
  const rebuild = createRequire(builder.resolve('@electron/rebuild'));
  const manifest = rebuild.resolve('node-gyp/package.json');
  const sourcePath = join(dirname(manifest), 'lib/install.js');
  patchNodeGyp(sourcePath);
}
