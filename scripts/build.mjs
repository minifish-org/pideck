import { build } from "esbuild";
import { prepareLicenses } from "./licenses.mjs";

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

if (Number(process.versions.node.split(".")[0]) >= 24) {
  let installed = true;
  try { import.meta.resolve("tui"); } catch { installed = false; }
  if (installed) builds.push(build({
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

await prepareLicenses();
