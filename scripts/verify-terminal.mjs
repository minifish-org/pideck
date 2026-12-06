import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { widthOf } from "tui";
import { openSmokeProvider } from "./smoke-provider.mjs";

const entry = fileURLToPath(new URL("../dist/tui/index.js", import.meta.url));
const exitMarker = "PIDECK_EXIT=";

export function openTerminalPty(args, { env = process.env, columns = 112, rows = 36 } = {}) {
  const socket = `pideck-${process.pid}-${randomUUID().slice(0, 8)}`;
  const tmux = (...arguments_) => execFileSync("tmux", ["-u", "-L", socket, "-f", "/dev/null", ...arguments_], {
    encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"],
  });
  // Keep the workspace's real exit code visible after the alternate screen
  // restores. A separate socket keeps the smoke PTY out of the user's tmux.
  tmux("new-session", "-d", "-x", String(columns), "-y", String(rows), "-s", "pideck",
    process.execPath, "--input-type=module", "-e", `
      import { spawnSync } from "node:child_process";
      const result = spawnSync(process.execPath, process.argv.slice(1), { stdio: "inherit" });
      console.log("\\n${exitMarker}" + result.status);
      setInterval(() => {}, 60_000);
    `, "--", entry, ...args);
  const capture = () => tmux("capture-pane", "-p", "-t", "pideck");
  const sendBytes = bytes => tmux("send-keys", "-H", "-t", "pideck",
    ...Array.from(Buffer.from(bytes), byte => byte.toString(16).padStart(2, "0")));
  const key = name => tmux("send-keys", "-t", "pideck", name);
  const mouse = (column, row, code, suffix = "M") => sendBytes(`\x1b[<${code};${column};${row}${suffix}`);
  return {
    capture,
    key,
    paste: value => sendBytes(`\x1b[200~${value}\x1b[201~`),
    resize: (width, height) => tmux("resize-window", "-t", "pideck", "-x", String(width), "-y", String(height)),
    click(label) {
      const lines = capture().split("\n");
      const row = lines.findIndex(line => line.includes(label));
      assert.notEqual(row, -1, `The terminal did not show "${label}".\n${capture()}`);
      const column = widthOf(lines[row].slice(0, lines[row].indexOf(label))) + 1;
      mouse(column, row + 1, 0);
      mouse(column, row + 1, 0, "m");
    },
    async waitFor(description, matches, timeout = 10_000) {
      const deadline = Date.now() + timeout;
      let screen;
      do {
        screen = capture();
        if (matches(screen)) return screen;
        await delay(40);
      } while (Date.now() < deadline);
      assert.fail(`Timed out waiting for ${description}.\n${screen}`);
    },
    async exit(code) {
      key("C-c");
      await this.waitFor("Pideck to exit", screen => screen.includes(`${exitMarker}${code}`));
    },
    close() {
      try { tmux("kill-server"); } catch { /* The test PTY may already have closed. */ }
    },
  };
}

async function verify() {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("Run the terminal acceptance test with Node.js 24 or newer.");
  }
  const directory = await mkdtemp(join(tmpdir(), "pideck-tui-smoke-"));
  const dataDir = join(directory, "data");
  const project = join(directory, "terminal-smoke-project");
  const file = join(project, "example.ts");
  const imagePath = "preview.png";
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
  const prompt = "Edit example.ts and verify the change.";
  const placeholder = "Message Pideck";
  const partial = "Package stream";
  const reply = "Package stream verified with the real coding tools.";
  const environment = { COLORTERM: "truecolor" };
  for (const name of ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR"]) {
    if (process.env[name]) environment[name] = process.env[name];
  }
  const provider = await openSmokeProvider({ imagePath });
  environment.AZURE_OPENAI_API_KEY = "pideck-smoke-key";
  environment.AZURE_OPENAI_BASE_URL = provider.endpoint;
  const args = ["--data-dir", dataDir, "--model", "azure/gpt-4.1"];
  let terminal;
  let contender;
  try {
    await mkdir(project);
    await writeFile(file, "export const result = 'before';\n");
    await writeFile(join(project, imagePath), Buffer.from(image, "base64"));
    contender = openTerminalPty([...args, "--project", project], { env: environment });
    await contender.waitFor("an explicit project trust prompt", screen => screen.includes("allow the agent to run commands there? [y/N]"));
    contender.key("n");
    contender.key("Enter");
    await contender.waitFor("declining the project", screen => screen.includes(`${exitMarker}0`));
    contender.close();
    contender = undefined;

    terminal = openTerminalPty([...args, "--trust", "--project", project], { env: environment });
    await terminal.waitFor("the workspace and composer", screen =>
      screen.includes("terminal-smoke-project") && screen.includes(placeholder));

    contender = openTerminalPty(args, { env: environment });
    await contender.waitFor("the other owner to be rejected", screen => screen.includes("workspace is already open"));
    contender.close();
    contender = undefined;

    terminal.click(placeholder);
    terminal.paste(prompt);
    await terminal.waitFor("the pasted first message", screen => screen.includes(prompt));
    terminal.key("Enter");
    await terminal.waitFor("an intermediate Azure SSE delta", screen =>
      screen.includes(partial) && !screen.includes(reply));
    await terminal.waitFor("the settled reply", screen => screen.includes(reply));
    assert.equal(await readFile(file, "utf8"), "export const result = 'after';\n");
    assert.ok(provider.requests.some(request => request.input.some(item =>
      item.type === "function_call_output" && String(item.output).includes("export const result = 'after'"))));
    terminal.resize(84, 28);
    await terminal.waitFor("the wrapped reply after terminal resize", screen =>
      screen.includes("Package stream verified with the real coding") && screen.includes("tools.")
        && !screen.includes(reply) && screen.split("\n").every(line => widthOf(line) <= 84));
    await terminal.exit(130);
    terminal.close();

    terminal = openTerminalPty(args, { env: environment });
    await terminal.waitFor("the persisted conversation after restart", screen => screen.includes(reply));
    terminal.click("Package stream verified");
    terminal.key("Home");
    await terminal.waitFor("the saved PNG tool result drawn by the TUI", screen =>
      screen.includes("Read · preview.png") && /[▀▄█]/u.test(screen));
    terminal.key("End");
    await terminal.waitFor("return to the latest reply", screen => screen.includes(reply));

    terminal.click("[ New session ]");
    await terminal.waitFor("a new-session draft", screen => screen.includes("What would you like to work on?")
      && screen.includes(placeholder) && screen.includes("Edit example") && !screen.includes("Untitled session"));
    terminal.click(placeholder);
    terminal.paste("Native continue check for Terminal Stop.");
    terminal.key("Enter");
    await terminal.waitFor("the running bash tool", screen => screen.includes("Running command") && screen.includes("[ Stop ]"));
    terminal.click("[ Stop ]");
    await terminal.waitFor("the cancelled task", screen => screen.includes("Cancelled"));
    terminal.click("Edit example");
    await terminal.waitFor("switching back to the saved conversation", screen => screen.includes(reply));

    await terminal.exit(130);
    console.log("Terminal trust prompt, Azure SSE, Durable tools, exclusive ownership, resize, image preview, session switching, and cancellation passed.");
  } finally {
    contender?.close();
    terminal?.close();
    await provider.close();
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await verify();
