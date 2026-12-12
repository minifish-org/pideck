import assert from "node:assert/strict";
import test from "node:test";

type Image = { version: string; name: string; digest: string };
const { releaseImage, updateCask } = await import(new URL("../scripts/update-homebrew-cask.mjs", import.meta.url).href) as {
  releaseImage(release: unknown): Image;
  updateCask(source: string, image: Image, checksums: string, downloadedDigest: string): string;
};

const digest = "a".repeat(64);
const name = "Pideck-0.10.0-arm64.dmg";
const asset = { name, state: "uploaded", digest: `sha256:${digest}` };
const release = { tag_name: "v0.10.0", draft: false, prerelease: false, assets: [asset] };
const image = { version: "0.10.0", name, digest };
const sums = `${digest}  ${name}\n${"c".repeat(64)}  appcast.xml\n`;
const cask = (version: string, checksum = "b".repeat(64)) => `cask "pideck" do
  version "${version}"
  sha256 "${checksum}"

  url "https://github.com/minifish-org/pideck/releases/download/v#{version}/Pideck-#{version}-arm64.dmg"
  auto_updates true
  app "Pideck.app"
end
`;

test("Homebrew accepts only a stable release with one uploaded Apple Silicon image", () => {
  assert.deepEqual(releaseImage(release), image);
  for (const change of [
    { draft: true }, { prerelease: true }, { tag_name: "v0.10.0-beta.1" }, { tag_name: "v0.10.0/other" },
    { assets: [] }, { assets: [asset, asset] }, { assets: [{ ...asset, state: "starter" }] },
    { assets: [{ ...asset, name: "Pideck-0.10.0-x64.dmg" }] }, { assets: [{ ...asset, digest: null }] },
  ]) assert.throws(() => releaseImage({ ...release, ...change }));
});

test("a Homebrew update advances numerically, preserves the cask and can be replayed", () => {
  const expected = cask("0.10.0", digest);
  assert.equal(updateCask(cask("0.9.99"), image, sums, digest), expected);
  assert.equal(updateCask(expected, image, sums, digest), expected);
  assert.throws(() => updateCask(cask("0.11.0"), image, sums, digest), /downgrade/);
  assert.throws(() => updateCask(cask("0.10.0"), image, sums, digest), /replace/);
  assert.throws(() => updateCask(expected.replace("github.com", "example.com"), image, sums, digest), /URL/);
});

test("Homebrew fails closed on missing, ambiguous or conflicting DMG checksums", () => {
  for (const manifest of ["", sums + sums, sums.replace(digest, "d".repeat(64)), sums.replace(name, name + ".zip")]) {
    assert.throws(() => updateCask(cask("0.9.0"), image, manifest, digest), /SHA256SUMS/);
  }
  assert.throws(() => updateCask(cask("0.9.0"), image, sums, "f".repeat(64)), /SHA256SUMS/);
});
