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
    dragTranscriptToTop() {
      const lines = capture().split("\n");
      const thumb = lines.reduce((bottom, line, index) => {
        const position = line.lastIndexOf("┃");
        if (position < 0) return bottom;
        const column = widthOf(line.slice(0, position)) + 1;
        return !bottom || column >= bottom.column ? { column, row: index + 1 } : bottom;
      }, undefined);
      assert.ok(thumb, `The terminal did not show a scrollbar thumb.\n${lines.join("\n")}`);
      mouse(thumb.column, thumb.row, 0);
      mouse(thumb.column - 1, 1, 32);
      mouse(thumb.column - 1, 1, 0, "m");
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
  const projectName = "terminal smoke project";
  const project = join(directory, projectName);
  const file = join(project, "example.ts");
  const imagePath = "preview.png";
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
  const prompt = "Edit example.ts and verify the change.";
  const newPrompt = "Native continue check for Terminal Stop.";
  const followUp = "Native tool cancellation: seek newest.";
  const logMarker = "TUI_FOLDED_LOG_END";
  const source = [
    "export const result = 'before';",
    ...Array.from({ length: 4 }, (_, index) => `// Fixture output ${index + 1}: ${"0123456789 ".repeat(11).trim()}`),
    `// ${logMarker}`,
    "",
  ].join("\n");
  const placeholder = "Message Pideck";
  const partial = "Package stream";
  const reply = "Package stream verified with the real coding tools.";
  const showSidebar = "[ Show sidebar ]";
  const hideSidebar = "[ Hide sidebar ]";
  const searchSessions = "[ Search sessions ]";
  const addProject = "[ Add project ]";
  const changes = "[ Changes ]";
  const environment = { COLORTERM: "truecolor" };
  for (const name of ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR"]) {
    if (process.env[name]) environment[name] = process.env[name];
  }
  const provider = await openSmokeProvider({ imagePath });
  environment.AZURE_OPENAI_BASE_URL = provider.endpoint;
  const args = ["--data-dir", dataDir, "--model", "azure/gpt-4.1"];
  let terminal;
  let contender;
  try {
    await Promise.all([mkdir(project), mkdir(dataDir, { mode: 0o700 })]);
    await writeFile(join(dataDir, "provider-credentials.json"), JSON.stringify({
      azure: { type: "api_key", key: "pideck-smoke-key" },
    }), { mode: 0o600 });
    await writeFile(file, source);
    await writeFile(join(project, imagePath), Buffer.from(image, "base64"));
    const git = (...args) => execFileSync("git", ["-c", `core.hooksPath=${join(directory, "no-hooks")}`, ...args],
      { cwd: project, stdio: "ignore" });
    git("init", "--quiet");
    git("add", "--", "example.ts", imagePath);
    git("-c", "user.email=test@example.invalid", "-c", "user.name=Pideck Smoke", "-c", "commit.gpgsign=false",
      "commit", "--quiet", "-m", "Fixture");
    contender = openTerminalPty([...args, project], { env: environment });
    await contender.waitFor("an unsaved directory to require Add project", screen =>
      screen.includes("Add project") && screen.includes(`${exitMarker}1`));
    contender.close();
    contender = undefined;

    terminal = openTerminalPty(args, { env: environment });
    await terminal.waitFor("the workspace without a project", screen =>
      screen.includes("[ Add project ]") && !screen.includes(projectName) && !screen.includes(placeholder));
    terminal.click("[ Add project ]");
    await terminal.waitFor("the project directory form", screen => screen.includes("Project directory"));
    terminal.paste(file);
    terminal.key("Enter");
    await terminal.waitFor("a directory error in the open form", screen =>
      screen.includes("The project directory is unavailable.") && screen.includes("Open project"));
    terminal.key("Escape");
    await terminal.waitFor("closing the invalid project form", screen =>
      screen.includes("[ Add project ]") && !screen.includes("Open project") && !screen.includes(placeholder));
    terminal.click("[ Add project ]");
    await terminal.waitFor("the fresh project directory form", screen => screen.includes("Project directory"));
    terminal.paste(project);
    terminal.key("Enter");
    await terminal.waitFor("the project added in TUI and its composer", screen =>
      screen.includes(projectName) && screen.includes(placeholder) && screen.includes("What would you like to work on?"));

    contender = openTerminalPty(args, { env: environment });
    await contender.waitFor("the other owner to be rejected", screen => screen.includes("workspace is already open"));
    contender.close();
    contender = undefined;

    terminal.paste(prompt);
    await terminal.waitFor("the first message in the focused composer", screen => screen.includes(prompt));
    terminal.key("Enter");
    await terminal.waitFor("an intermediate Azure SSE delta", screen =>
      screen.includes(partial) && !screen.includes(reply));
    await terminal.waitFor("the settled reply", screen => screen.includes(reply));
    assert.equal(await readFile(file, "utf8"), source.replace("'before'", "'after'"));
    assert.ok(provider.requests.some(request => request.input.some(item =>
      item.type === "function_call_output" && String(item.output).includes("export const result = 'after'"))));

    const hasTitlebar = (screen, sidebar) => {
      const titlebar = screen.split("\n").slice(0, 5).join("\n");
      return titlebar.includes(sidebar) && titlebar.includes("Edit example") && titlebar.includes(changes);
    };
    async function verifyComposerFocus(from) {
      terminal.paste("§");
      await terminal.waitFor(`focus returning to the composer from ${from}`, screen => screen.includes("§"));
      terminal.key("BSpace");
      await terminal.waitFor("the cleared composer after checking focus", screen =>
        screen.includes(placeholder) && !screen.includes("§"));
    }

    terminal.resize(150, 36);
    await terminal.waitFor("the wide titlebar with a docked sidebar", screen =>
      hasTitlebar(screen, hideSidebar) && screen.includes(searchSessions) && screen.includes(reply));
    terminal.click(hideSidebar);
    await terminal.waitFor("the wide titlebar with its sidebar collapsed", screen =>
      hasTitlebar(screen, showSidebar) && !screen.includes(searchSessions) && screen.includes(reply));

    terminal.click("[ Model ]");
    await terminal.waitFor("the model dialog over the composer", screen =>
      screen.includes("Choose a model") && screen.includes("Search models or providers") && screen.includes(placeholder));
    terminal.paste("unmatched-model-check");
    await terminal.waitFor("the model dialog receiving keyboard input", screen =>
      screen.includes("unmatched-model-check") && screen.includes("No models match your search."));
    terminal.key("Escape");
    await terminal.waitFor("the model dialog dismissed", screen => !screen.includes("Choose a model") && screen.includes(reply));
    await verifyComposerFocus("the model dialog");

    terminal.click(showSidebar);
    await terminal.waitFor("the wide sidebar reopened", screen =>
      hasTitlebar(screen, hideSidebar) && screen.includes(searchSessions) && screen.includes(addProject));
    terminal.click(searchSessions);
    await terminal.waitFor("the session search dialog over the composer", screen =>
      screen.includes("Search by session or project") && screen.includes(placeholder));
    terminal.paste("unmatched-session-check");
    await terminal.waitFor("the session search dialog receiving keyboard input", screen =>
      screen.includes("unmatched-session-check") && screen.includes("No matching sessions."));
    terminal.key("Escape");
    await terminal.waitFor("the session search dialog dismissed", screen =>
      !screen.includes("No matching sessions.") && screen.includes(reply));
    await verifyComposerFocus("session search");

    terminal.click(addProject);
    await terminal.waitFor("the Add project dialog over the composer", screen =>
      screen.includes("Project directory") && screen.includes("Open project") && screen.includes(placeholder));
    terminal.key("Escape");
    await terminal.waitFor("the Add project dialog dismissed", screen => !screen.includes("Project directory") && screen.includes(reply));
    await verifyComposerFocus("Add project");

    terminal.resize(72, 36);
    await terminal.waitFor("the compact titlebar with its drawer closed", screen =>
      hasTitlebar(screen, showSidebar) && !screen.includes(searchSessions) && screen.includes(placeholder));
    terminal.click(showSidebar);
    await terminal.waitFor("the compact sidebar opened as a drawer", screen =>
      hasTitlebar(screen, hideSidebar) && screen.includes(searchSessions) && screen.includes(addProject));
    terminal.key("Escape");
    await terminal.waitFor("the compact drawer dismissed", screen =>
      hasTitlebar(screen, showSidebar) && !screen.includes(searchSessions) && screen.includes(placeholder));
    terminal.key("Enter");
    await terminal.waitFor("Escape returned focus to the sidebar toggle", screen =>
      hasTitlebar(screen, hideSidebar) && screen.includes(searchSessions));
    terminal.click("▸ Edit example");
    await terminal.waitFor("the compact drawer dismissed when selecting a session", screen =>
      hasTitlebar(screen, showSidebar) && !screen.includes(searchSessions) && screen.includes(placeholder));
    await verifyComposerFocus("selecting a session in the compact sidebar");

    terminal.resize(44, 26);
    await terminal.waitFor("a readable titlebar and composer in a very narrow terminal", screen =>
      screen.includes("[ ≡ ]") && screen.includes("[ … ]") && screen.includes(changes) && screen.includes(placeholder));
    terminal.click("[ ≡ ]");
    await terminal.waitFor("a mouse-accessible close action in the drawer", screen => screen.includes("[ Close sidebar ]"));
    terminal.click("[ Close sidebar ]");
    await terminal.waitFor("the drawer to close by mouse", screen => !screen.includes(searchSessions) && screen.includes(placeholder));

    terminal.resize(150, 36);
    await terminal.waitFor("the wide sidebar docked again", screen => hasTitlebar(screen, hideSidebar) && screen.includes(searchSessions));
    terminal.click(changes);
    const hasReview = screen => screen.includes("Refresh changes") && screen.includes("example.ts")
      && screen.includes("export const result = 'after';");
    await terminal.waitFor("the wide review next to the saved reply and composer", screen =>
      hasReview(screen) && screen.includes(reply) && screen.includes(placeholder));
    terminal.click("[ Model ]");
    await terminal.waitFor("a model dialog while Changes is docked", screen => screen.includes("Search models or providers"));
    terminal.key("Escape");
    await terminal.waitFor("the same docked review after dismissing the model dialog", screen =>
      hasReview(screen) && screen.includes(reply) && !screen.includes("Search models or providers"));

    terminal.resize(112, 36);
    await terminal.waitFor("the same review over the narrow conversation", screen =>
      hasTitlebar(screen, hideSidebar) && hasReview(screen) && !screen.includes(reply) && !screen.includes(placeholder));
    terminal.click("[ Back to chat ]");
    await terminal.waitFor("the previous reply and composer after closing review", screen =>
      screen.includes(reply) && screen.includes(placeholder) && !hasReview(screen));
    terminal.key("Enter");
    await terminal.waitFor("reopening review from the focused Changes toggle", screen => hasReview(screen));
    terminal.key("Escape");
    await terminal.waitFor("the conversation after dismissing review with Escape", screen =>
      screen.includes(reply) && screen.includes(placeholder) && !hasReview(screen));

    await terminal.waitFor("a folded shell tool card", screen => screen.includes("Shell ·") && !screen.includes(logMarker));
    terminal.click("Shell ·");
    await terminal.waitFor("the expanded shell log", screen => screen.includes(logMarker));
    terminal.click("Shell ·");
    await terminal.waitFor("the re-collapsed shell log", screen => screen.includes(reply) && !screen.includes(logMarker));
    terminal.resize(84, 28);
    await terminal.waitFor("the wrapped reply after terminal resize", screen =>
      screen.includes("Package stream verified") && screen.includes("tools.")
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

    terminal.click("[ + ]");
    await terminal.waitFor("a new-session draft", screen => screen.includes("What would you like to work on?")
      && screen.includes(placeholder) && screen.includes("Edit example") && !screen.includes("Untitled session"));
    terminal.paste(newPrompt);
    await terminal.waitFor("focus in the new-session composer", screen => screen.includes(newPrompt));
    terminal.key("Enter");
    await terminal.waitFor("the running bash tool", screen => screen.includes("Running command") && screen.includes("[ Stop ]"));
    await terminal.waitFor("the elapsed run clock to advance", screen => /00:0[1-9]\s+\[ Stop \]/.test(screen));
    terminal.click("[ Stop ]");
    await terminal.waitFor("the cancelled task", screen => screen.includes("Cancelled"));
    terminal.click("Edit example");
    await terminal.waitFor("switching back to the saved conversation", screen => screen.includes(reply));
    terminal.paste(followUp);
    await terminal.waitFor("focus in the reopened session's composer", screen => screen.includes(followUp));
    terminal.resize(84, 21);
    await terminal.waitFor("a transcript with a visible scrollbar", screen =>
      screen.includes("Package stream") && screen.includes("┃")
        && screen.split("\n").every(line => widthOf(line) <= 84));
    terminal.dragTranscriptToTop();
    await terminal.waitFor("the scrollbar drag to the start of the conversation", screen =>
      screen.includes("Read · preview.png") && !screen.includes("Package stream"));
    terminal.click(followUp);
    assert.ok(!terminal.capture().includes("Package stream"), "Focusing the composer should leave the transcript scrolled up.");
    terminal.key("Enter");
    await terminal.waitFor("the new message in the transcript before the reply completes", screen =>
      screen.includes(followUp) && screen.includes("Running command") && screen.includes("Write a follow-up")
        && !screen.includes("Read · preview.png"));
    terminal.click("[ Stop ]");
    await terminal.waitFor("the cancelled send from a scrolled position", screen => screen.includes("Cancelled"));

    await terminal.exit(130);
    console.log("Terminal project addition, saved workspace and credentials after restart, Azure SSE, Durable tools, ownership, responsive titlebar, sidebar, dialogs and review, images, session focus, folded logs, scrollbar drag, send autoscroll, and cancellation passed.");
  } finally {
    contender?.close();
    terminal?.close();
    await provider.close();
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await verify();
