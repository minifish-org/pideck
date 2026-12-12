import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const version = "1.10.0-pideck.1";
const release = "23b38e60d3506a7fefc2b31db65e680f4d7a8350";
const deletionBase = "29e3fccf70859dead1b84d75ef79df058110a6f3";
const deletionHead = "4a3eb18cb08e81b78bd7a8aea61e736acd5fb1bf";
const deletionDiffSHA256 = "b605a10bbd2d8a5806d1be1f86977f346d8e3522210eefb7a0dd0d9c08c9733a";
const root = fileURLToPath(new URL("../", import.meta.url));
const vendor = join(root, "vendor");
const artifact = join(vendor, `pi-durable-${version}.tgz`);
const installed = join(root, "node_modules");
const deletionCompat = join(vendor, "pi-durable-delete-compat.patch");
const localPatch = join(vendor, "pi-durable-drain.patch");
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const json = path => JSON.parse(readFileSync(path, "utf8"));
const packageVersion = path => json(join(path, "package.json")).version;

assert.ok(process.argv.length === 2 || process.argv.length === 3 && process.argv[2] === "--check",
  "Usage: node vendor/rebuild-pi-durable.mjs [--check]");
assert.equal(packageVersion(join(installed, "typescript")), "7.0.2");

const temporary = mkdtempSync(join(tmpdir(), "pideck-vendor-durable-"));
try {
  const source = join(temporary, "pi");
  const git = (...args) => execFileSync("git", ["-C", source, ...args], { encoding: "utf8" });
  execFileSync("git", ["init", "--quiet", source]);
  git("config", "core.autocrlf", "false");
  git("remote", "add", "origin", "https://github.com/earendil-works/pi.git");
  git("fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", release);
  git("sparse-checkout", "set", "packages/durable");
  git("checkout", "--quiet", "--detach", "FETCH_HEAD");
  assert.equal(git("rev-parse", "HEAD").trim(), release);

  const upstreamPatch = join(temporary, "delete-conversations.diff");
  execFileSync("curl", ["-q", "--fail", "--silent", "--show-error", "--location", "--retry", "2",
    "--header", "Accept: application/vnd.github.diff", "--output", upstreamPatch,
    `https://api.github.com/repos/earendil-works/pi/compare/${deletionBase}...${deletionHead}`]);
  assert.equal(hash(upstreamPatch), deletionDiffSHA256);
  // Apply the pinned PR to the published source. Three files need its changes
  // rebased on Pi's identity checks, bound limits and indexed-string migration.
  git("apply", "--exclude=packages/durable/src/session/transaction.ts",
    "--exclude=packages/durable/src/storage/sqlite/migrations.ts", "--exclude=packages/durable/src/storage/sqlite/storage.ts",
    "--include=packages/durable/src/**", upstreamPatch);
  git("apply", "--include=packages/durable/src/**", deletionCompat);
  git("apply", "--include=packages/durable/**", localPatch);

  const packageDirectory = join(source, "packages", "durable");
  const metadataPath = join(packageDirectory, "package.json");
  const metadata = json(metadataPath);
  assert.equal(metadata.version, "1.10.0");
  const nested = join(installed, "@earendil-works", "pi-durable", "node_modules");
  for (const [name, expected] of Object.entries(metadata.dependencies)) {
    const nestedDependency = join(nested, name);
    const dependency = existsSync(nestedDependency) ? nestedDependency : join(installed, name);
    assert.equal(packageVersion(dependency), expected, name);
  }
  symlinkSync(installed, join(source, "node_modules"), "junction");
  if (existsSync(nested)) symlinkSync(nested, join(packageDirectory, "node_modules"), "junction");
  metadata.version = version;
  metadata.license = "MIT AND AGPL-3.0-only";
  metadata.files.push("LICENSE-PIDECK");
  metadata.pideckVendor = { release, deletionBase, deletionHead, deletionDiffSHA256,
    deletionCompatSHA256: hash(deletionCompat), drainDiffSHA256: hash(localPatch) };
  writeFileSync(metadataPath, JSON.stringify(metadata, null, "\t") + "\n");
  copyFileSync(join(source, "LICENSE"), join(packageDirectory, "LICENSE"));
  copyFileSync(join(root, "LICENSE"), join(packageDirectory, "LICENSE-PIDECK"));

  execFileSync(process.execPath, [join(installed, "typescript", "bin", "tsc"), "--noEmitOnError", "-p",
    join(packageDirectory, "tsconfig.build.json")], { stdio: "inherit" });
  const pack = JSON.parse(execFileSync("npm", ["pack", packageDirectory, "--ignore-scripts",
    "--pack-destination", temporary, "--json"], { cwd: temporary, encoding: "utf8" }));
  const archive = Array.isArray(pack) ? pack[0] : pack[metadata.name];
  assert.ok(archive?.filename, "npm did not report the generated Durable archive.");
  const compiled = join(temporary, archive.filename);
  if (process.argv[2] === "--check") assert.equal(hash(compiled), hash(artifact), "Vendored archive differs from the rebuild.");
  else copyFileSync(compiled, artifact);
  console.log(`${hash(compiled)}  ${artifact}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
