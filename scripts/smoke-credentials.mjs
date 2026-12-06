import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { _electron } from "playwright";
import { openSmokeProvider } from "./smoke-provider.mjs";
import { openTerminalPty } from "./verify-terminal.mjs";

const { values } = parseArgs({ options: { app: { type: "string" }, help: { type: "boolean", short: "h" } } });
if (values.help) {
  console.log("Usage: npm run smoke:credentials -- [--app release/mac-arm64/Pideck.app]");
  process.exit(0);
}
assert.equal(process.platform, "darwin", "The packaged credential smoke test currently supports macOS.");
execFileSync("tmux", ["-V"], { stdio: "ignore" });
const repository = fileURLToPath(new URL("../", import.meta.url));
const bundle = await realpath(values.app ? resolve(values.app) : join(repository, "release", `mac-${process.arch}`, "Pideck.app"));
assert.equal(basename(bundle), "Pideck.app");
const info = join(bundle, "Contents", "Info.plist");
assert.equal(execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", info], { encoding: "utf8" }).trim(),
  "works.pideck.desktop", "Use a packaged Pideck application.");
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], { stdio: "pipe" });
const executable = join(bundle, "Contents", "MacOS", "Pideck");

const root = await mkdtemp(join(tmpdir(), "pideck-credentials-"));
const profile = join(root, "profile");
const home = join(root, "home");
const project = join(root, "credential-smoke-project");
const credentialPath = join(profile, "provider-credentials.json");
const obsoletePath = join(profile, "provider-credentials");
const obsoleteBlob = "old encrypted credential fixture";
const fixtureKey = "pideck-smoke-key";
const reply = "Package stream verified with the real coding tools.";
// Supply only a loopback provider URL. A key inherited from the test runner
// would hide a regression when either client reopens the saved credentials.
const environment = { HOME: home, XDG_CONFIG_HOME: join(root, "config"),
  GOOGLE_APPLICATION_CREDENTIALS: join(root, "absent-google-credentials"), COLORTERM: "truecolor" };
for (const name of ["PATH", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR"]) {
  if (process.env[name]) environment[name] = process.env[name];
}

let provider;
let app;
let terminal;
const processIds = new Set();

async function launch() {
  app = await _electron.launch({ executablePath: executable, env: environment,
    args: [`--user-data-dir=${profile}`, "-SUEnableAutomaticChecks", "NO"], timeout: 30_000 });
  const pid = app.process().pid;
  assert.ok(!processIds.has(pid), "A restart reused the previous desktop process.");
  processIds.add(pid);
  const identity = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, profile: app.getPath("userData"),
    executable: process.execPath }));
  assert.ok(identity.packaged && await realpath(identity.profile) === await realpath(profile)
    && await realpath(identity.executable) === executable, "The launched application is outside the isolated profile or package.");
  await app.evaluate(({ dialog, Notification }, directory) => {
    Notification.isSupported = () => false;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, project);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await page.waitForFunction(() => Boolean(window.pideck));
  return page;
}

async function quit() {
  const running = app;
  const child = running.process();
  const ended = child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve([child.exitCode, child.signalCode]) : once(child, "exit");
  await running.close();
  app = undefined;
  const [code, signal] = await ended;
  assert.ok(code === 0 && signal === null, "The desktop application did not quit cleanly.");
}

async function readSavedFile() {
  const info = await lstat(credentialPath);
  assert.ok(info.isFile() && info.uid === process.getuid() && (info.mode & 0o777) === 0o600,
    "The saved credential must be a regular owner-only file with mode 0600.");
  const disk = await readFile(credentialPath, "utf8");
  const records = JSON.parse(disk);
  assert.ok(records.azure?.type === "api_key" && records.azure.key === fixtureKey,
    "The GUI did not save the expected dummy connection.");
  return disk;
}

function requested(message) {
  return provider.requests.some(request => JSON.stringify(request.input.findLast(item => item.role === "user")?.content)?.includes(message));
}

async function terminalRound(sessionId, message) {
  terminal = openTerminalPty(["--data-dir", profile, "--project", project, "--session", sessionId,
    "--model", "azure/gpt-4.1"], { env: environment, columns: 144, rows: 65 });
  const before = await terminal.waitFor("the restored session", screen => screen.includes(reply) && screen.includes("Message Pideck"));
  terminal.paste(message);
  await terminal.waitFor("the typed message", screen => screen.includes(message));
  terminal.key("Enter");
  await terminal.waitFor("a fresh reply authenticated with the saved key", screen => requested(message)
    && screen.includes(message) && screen.split(reply).length > before.split(reply).length, 20_000);
  await terminal.exit(130);
  terminal.close();
  terminal = undefined;
}

try {
  await Promise.all([profile, home, project].map(directory => mkdir(directory, { mode: 0o700 })));
  await writeFile(obsoletePath, obsoleteBlob, { mode: 0o600 });
  await writeFile(join(project, "example.ts"), "export const result = 'before';\n");
  provider = await openSmokeProvider();
  environment.AZURE_OPENAI_BASE_URL = provider.endpoint;

  const setup = await launch();
  const initial = await setup.evaluate(() => window.pideck.invoke("model:list"));
  assert.equal(initial.savedConnectionsPending, false, "The obsolete encrypted store affected startup.");
  await setup.locator("#workspace-open-project").click();
  await setup.getByRole("button", { name: "Connect a provider", exact: true }).click();
  const providers = setup.getByRole("dialog", { name: "Model providers" });
  await providers.getByRole("combobox", { name: "Provider" }).selectOption("azure");
  await providers.getByRole("button", { name: "OpenAI API key", exact: true }).click();
  await providers.getByLabel("Enter Azure OpenAI API key", { exact: true }).fill(fixtureKey);
  await providers.getByRole("button", { name: "Continue", exact: true }).click();
  await providers.getByText("Azure connected.", { exact: true }).waitFor();
  await providers.getByRole("button", { name: "Close settings" }).click();
  const saved = await readSavedFile();
  await quit();

  const cold = await launch();
  const catalog = await cold.evaluate(() => window.pideck.invoke("model:list"));
  assert.equal(catalog.savedConnectionsPending, true, "The new process did not discover the shared credential file.");
  const modelName = catalog.models.find(model => model.provider === "azure" && model.id === "gpt-4.1")?.name;
  assert.ok(modelName, "The expected fixture model is unavailable.");
  await cold.getByRole("button", { name: "Model", exact: true }).click();
  const picker = cold.getByRole("region", { name: "Choose a model" });
  await picker.getByRole("searchbox", { name: "Search models" }).fill("gpt-4.1");
  await picker.getByRole("button", { name: /\bAzure\b/i }).filter({ has: cold.getByText(modelName, { exact: true }) }).click();
  const prompt = "Check the saved GUI connection after restart.";
  await cold.getByRole("textbox", { name: "Message Pideck", exact: true }).fill(prompt);
  await cold.getByRole("button", { name: "Send", exact: true }).click();
  await cold.getByRole("article", { name: "Pideck", exact: true }).getByText(reply, { exact: true }).waitFor();
  assert.ok(requested(prompt), "The restarted GUI never made an authenticated request.");
  assert.equal(await readFile(join(project, "example.ts"), "utf8"), "export const result = 'after';\n");
  const sessions = await cold.evaluate(async () => {
    const [project] = await window.pideck.invoke("project:list");
    return window.pideck.invoke("session:list", { projectId: project.id });
  });
  assert.equal(sessions.length, 1);
  await quit();

  await terminalRound(sessions[0].id, "Check the saved connection in the terminal.");
  await terminalRound(sessions[0].id, "Check the saved terminal connection after restart.");
  assert.equal(provider.failures.length, 0, "The local provider rejected a request.");
  assert.ok(await readSavedFile() === saved && await readFile(obsoletePath, "utf8") === obsoleteBlob,
    "A restart changed the saved or obsolete credential file.");
  console.log("Desktop setup, owner-only credential file, packaged desktop restart, and independent terminal restart passed.");
} finally {
  terminal?.close();
  try { await app?.close(); } finally {
    await provider?.close();
    await rm(root, { recursive: true, force: true });
  }
}
