import { existsSync } from "node:fs";

const entry = new URL("../dist/tui/index.js", import.meta.url);
let error;
if (Number(process.versions.node.split(".")[0]) < 24) {
  error = "Pideck's terminal client requires Node.js 24 or newer.";
} else {
  try { import.meta.resolve("tui"); }
  catch { error = "Install the terminal dependency with npm ci under Node.js 24 or newer."; }
  if (!error && !existsSync(entry)) error = "Build the terminal client first with npm run build.";
}
if (error) {
  process.stderr.write(`${error}\n`);
  process.exitCode = 1;
} else {
  const { startTerminal } = await import(entry.href);
  await startTerminal(process.argv.slice(2));
}
