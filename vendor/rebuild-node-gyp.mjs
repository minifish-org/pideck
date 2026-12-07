import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchNodeGyp } from '../scripts/prepare-build-toolchain.mjs';

const upstream = '12.4.0';
const version = '12.4.0-pideck.1';
const tarVersion = '8.1.4';
const integrity = 'OMcPNvqTCFUnNaBlmdgq+lfNqY7gTiSmNRDjY3uAXRyudeKZEZxu3CLtjMQrx4zZxCX2b/mpNqTtwuCJgXhHkw==';
const hash = (path, algorithm, format) => createHash(algorithm).update(readFileSync(path)).digest(format);
const artifact = fileURLToPath(new URL(`node-gyp-${version}.tgz`, import.meta.url));

assert.ok(process.argv.length === 2 || process.argv.length === 3 && process.argv[2] === '--check',
  'Usage: node vendor/rebuild-node-gyp.mjs [--check]');
const temporary = mkdtempSync(join(tmpdir(), 'pideck-vendor-node-gyp-'));
try {
  const pack = (source) => execFileSync('npm', ['pack', source, '--ignore-scripts',
    '--registry=https://registry.npmjs.org', '--pack-destination', temporary, '--silent'], {
    cwd: temporary, encoding: 'utf8',
  }).trim();
  const archive = join(temporary, pack(`node-gyp@${upstream}`));
  assert.equal(hash(archive, 'sha512', 'base64'), integrity, 'Unexpected upstream node-gyp archive integrity.');

  const source = join(temporary, 'node-gyp');
  mkdirSync(source);
  execFileSync('tar', ['-xzf', archive, '-C', source, '--strip-components=1']);
  patchNodeGyp(join(source, 'lib/install.js'));
  const manifest = join(source, 'package.json');
  const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
  assert.equal(metadata.version, upstream);
  metadata.version = version;
  metadata.dependencies.tar = tarVersion;
  writeFileSync(manifest, JSON.stringify(metadata, null, 2) + '\n');

  const rebuilt = join(temporary, pack(source));
  const digest = hash(rebuilt, 'sha256', 'hex');
  if (process.argv[2] === '--check') assert.equal(digest, hash(artifact, 'sha256', 'hex'), 'Vendored node-gyp differs from the rebuild.');
  else copyFileSync(rebuilt, artifact);
  console.log(`${digest}  ${artifact}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
