import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { applyNpmTarMigration, npmVersion, prepareNpmRuntime } = await import(new URL('../scripts/npm-runtime.mjs', import.meta.url).href) as {
  applyNpmTarMigration(runtime: string, metadata: string): Promise<void>;
  npmVersion: string;
  prepareNpmRuntime(nodeDirectory: string, cacheDirectory: string): Promise<unknown>;
};

test('a tampered cached npm archive is rejected before extraction or runtime replacement', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'pideck-npm-integrity-'));
  const cache = join(temporary, 'cache');
  const node = join(temporary, 'node');
  try {
    await Promise.all([mkdir(cache), mkdir(node)]);
    await writeFile(join(cache, `npm-${npmVersion}.tgz`), 'not the official npm archive');
    await assert.rejects(prepareNpmRuntime(node, cache), /does not match the pinned upstream integrity/);
    assert.deepEqual(await readdir(node), []);
    assert.deepEqual(await readdir(cache), [`npm-${npmVersion}.tgz`]);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('the bundled npm tar migration validates patch, original and resulting bytes before writing', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'pideck-npm-tar-migration-'));
  const metadata = join(temporary, 'metadata');
  const first = 'lib/utils/tar.js';
  const second = 'node_modules/pacote/lib/dir.js';
  const firstPath = join(temporary, first);
  const secondPath = join(temporary, second);
  const patchPath = join(metadata, 'tar-v8.patch');
  const manifestPath = join(metadata, 'tar-v8.json');
  const before = 'module.exports = 7;\n';
  const after = 'module.exports = 8;\n';
  const patch = [first, second].map(file => `--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-${before}+${after}`).join('');
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const hashes = { before: hash(before), after: hash(after) };
  try {
    await Promise.all([metadata, join(temporary, 'lib/utils'), join(temporary, 'node_modules/pacote/lib')]
      .map(path => mkdir(path, { recursive: true })));
    await Promise.all([writeFile(firstPath, before), writeFile(secondPath, after),
      writeFile(patchPath, patch + 'tampered'),
      writeFile(manifestPath, JSON.stringify({ sha256: hash(patch), files: { [first]: hashes, [second]: hashes } }))]);
    await assert.rejects(applyNpmTarMigration(temporary, metadata), /patch checksum/);
    await writeFile(patchPath, patch);
    await assert.rejects(applyNpmTarMigration(temporary, metadata), /source before tar migration/);
    assert.equal(await readFile(firstPath, 'utf8'), before);
    await writeFile(secondPath, before);
    await writeFile(manifestPath, JSON.stringify({ sha256: hash(patch), files: {
      [first]: hashes, [second]: { ...hashes, after: hash(before) },
    } }));
    await assert.rejects(applyNpmTarMigration(temporary, metadata), /source after tar migration/);
    assert.equal(await readFile(firstPath, 'utf8'), before);
    await writeFile(manifestPath, JSON.stringify({ sha256: hash(patch), files: { [first]: hashes, [second]: hashes } }));
    await applyNpmTarMigration(temporary, metadata);
    assert.equal(await readFile(firstPath, 'utf8'), after);
    assert.equal(await readFile(secondPath, 'utf8'), after);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});
