import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = "minifish-org/pideck";
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sha256 = data => createHash("sha256").update(data).digest("hex");

export function releaseImage(release) {
  const version = release.tag_name?.slice(1);
  if (release.draft !== false || release.prerelease !== false ||
      !release.tag_name?.startsWith("v") || !versionPattern.test(version)) {
    throw new Error("Expected a published stable Pideck vMAJOR.MINOR.PATCH release.");
  }
  const name = `Pideck-${version}-arm64.dmg`;
  const images = release.assets.filter(asset => asset.name === name && asset.state === "uploaded");
  if (images.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(images[0].digest)) {
    throw new Error(`Missing a unique uploaded ${name} with its GitHub SHA-256 digest.`);
  }
  return { version, name, digest: images[0].digest.slice(7) };
}

export function updateCask(source, image, checksums, downloadedDigest) {
  const entries = checksums.split(/\r?\n/).filter(line => line.endsWith(`  ${image.name}`));
  if (entries.length !== 1 || entries[0] !== `${image.digest}  ${image.name}` || downloadedDigest !== image.digest) {
    throw new Error("The DMG, GitHub digest and SHA256SUMS must agree.");
  }
  const header = /^cask "pideck" do\n  version "([^"]+)"\n  sha256 "([a-f0-9]{64})"\n/;
  const current = header.exec(source);
  if (!current || !versionPattern.test(current[1]) ||
      !source.includes(`url "https://github.com/${repo}/releases/download/v#{version}/Pideck-#{version}-arm64.dmg"`)) {
    throw new Error("Unexpected Pideck cask layout or download URL.");
  }
  const from = current[1].split(".").map(BigInt);
  const to = image.version.split(".").map(BigInt);
  const difference = from.findIndex((part, index) => part !== to[index]);
  if (difference < 0 && current[2] !== image.digest) throw new Error("Refusing to replace a published version's checksum.");
  if (difference >= 0 && from[difference] > to[difference]) throw new Error("Refusing to downgrade Pideck.");
  return source.replace(header, `cask "pideck" do\n  version "${image.version}"\n  sha256 "${image.digest}"\n`);
}

function verifyImage(image, directory) {
  // Use fixed public URLs. Never execute the release or mount its disk image.
  for (const name of [image.name, "SHA256SUMS"]) {
    execFileSync("curl", ["--proto", "=https", "--fail", "--silent", "--show-error", "--location",
      "--retry", "4", "--retry-all-errors", "--output", join(directory, name),
      `https://github.com/${repo}/releases/download/v${image.version}/${name}`]);
  }
  const dmg = join(directory, image.name);
  const digest = execFileSync("shasum", ["-a", "256", dmg], { encoding: "utf8" }).slice(0, 64);
  // Pin the Developer ID Application chain, Apple team and versioned disk image identifier.
  const requirement = [
    "anchor apple generic",
    "certificate 1[field.1.2.840.113635.100.6.2.6]",
    "certificate leaf[field.1.2.840.113635.100.6.1.13]",
    'certificate leaf[subject.OU] = "6M37Q3X9PJ"',
    `identifier "Pideck-${image.version}-arm64"`,
  ].join(" and ");
  execFileSync("codesign", ["--verify", "--strict", `-R=${requirement}`, dmg], { stdio: "inherit" });
  execFileSync("xcrun", ["stapler", "validate", dmg], { stdio: "inherit" });
  return { digest, checksums: readFileSync(join(directory, "SHA256SUMS"), "utf8") };
}

if (import.meta.main) {
  const path = process.argv[2];
  const source = readFileSync(path, "utf8");
  const release = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/releases/latest`], { encoding: "utf8" }));
  const image = releaseImage(release);
  const directory = mkdtempSync(join(tmpdir(), "pideck-cask-"));
  try {
    const { checksums, digest } = verifyImage(image, directory);
    const candidate = updateCask(source, image, checksums, digest);
    if (candidate !== source) writeFileSync(path, candidate);
    console.log(`Verified ${image.name} (${digest}). Cask ${candidate === source ? "already current" : "updated"}.`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, [
        `version=${image.version}`, `sha256=${digest}`, `before=${sha256(source)}`, `after=${sha256(candidate)}`, "",
      ].join("\n"));
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
}
