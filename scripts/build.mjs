import { build } from "esbuild";
import { rm, writeFile } from "node:fs/promises";
import { prepareLicenses } from "./licenses.mjs";

const terminalMarker = "dist/tui/terminal-cli-v1";
await rm(terminalMarker, { force: true });
const builds = [
  build({
    entryPoints: { "main/index": "src/main/index.ts", "host/worker": "src/host/worker.ts" },
    outdir: "dist",
    platform: "node",
    format: "esm",
    packages: "external",
    bundle: true,
    target: "node22",
    sourcemap: true,
  }),
  build({
    entryPoints: ["src/main/preload.ts"],
    outfile: "dist/main/preload.cjs",
    platform: "node",
    format: "cjs",
    external: ["electron"],
    bundle: true,
    target: "node22",
  }),
  build({
    entryPoints: ["src/automation/cli.ts"],
    outfile: "dist/automation/cli.cjs",
    platform: "node",
    format: "cjs",
    packages: "external",
    bundle: true,
    target: "node22",
  }),
];

const supportsTerminal = Number(process.versions.node.split(".")[0]) >= 24;
if (supportsTerminal) {
  builds.push(build({
    entryPoints: ["src/tui/index.ts"],
    outfile: "dist/tui/index.js",
    platform: "node",
    format: "esm",
    packages: "external",
    bundle: true,
    target: "node24",
    sourcemap: true,
  }));
}

await Promise.all(builds);
if (supportsTerminal) await writeFile(terminalMarker, "Pideck terminal entry 1\n");

await prepareLicenses();
