import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { constants as osConstants, homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { hasSavedCredentials } from "../main/credentials.js";
import { terminalAppFlag, terminalAppProfile, terminalAppResource } from "../shared/terminal-launch.js";

type DesktopApp = { executable: string; directory?: string };

async function exists(path: string, mode = constants.F_OK): Promise<boolean> {
  return access(path, mode).then(() => true, () => false);
}

async function packagedDesktop(path: string): Promise<DesktopApp | undefined> {
  const mac = process.platform === "darwin";
  const resources = mac ? join(path, "Contents", "Resources") : join(dirname(path), "resources");
  // An older desktop app would interpret the invocation as a normal launch.
  if (!await exists(join(resources, terminalAppResource))) return;
  const executable = mac ? join(path, "Contents", "MacOS", "Pideck") : path;
  if (await exists(executable, constants.X_OK)) return { executable };
}

async function checkoutDesktop(): Promise<DesktopApp | undefined> {
  const directory = fileURLToPath(new URL("../../", import.meta.url));
  if (!await exists(join(directory, "dist", "tui", terminalAppResource))) return;
  try {
    // The Electron package entry can install a missing binary or honor an env
    // override. Locate the checkout's existing binary without executing it.
    const packageDir = dirname(createRequire(import.meta.url).resolve("electron/package.json"));
    const electronDist = join(packageDir, "dist");
    const relativePath = (await readFile(join(packageDir, "path.txt"), "utf8")).trim();
    const executable = resolve(electronDist, relativePath);
    if (executable.startsWith(electronDist + sep) && await exists(executable, constants.X_OK)) {
      return { executable, directory };
    }
  } catch { /* A Node-only terminal can still use provider environment credentials. */ }
}

async function findDesktop(): Promise<DesktopApp | undefined> {
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
  const customApp = process.env.PIDECK_DESKTOP_PATH;
  if (customApp) {
    if (!isAbsolute(customApp)) throw new Error("PIDECK_DESKTOP_PATH must be an absolute path to Pideck.");
    const desktop = await packagedDesktop(customApp);
    if (!desktop) throw new Error("PIDECK_DESKTOP_PATH must point to a Pideck build with terminal support.");
    return desktop;
  }
  const checkout = await checkoutDesktop();
  if (checkout) return checkout;
  const home = homedir();
  const localPrograms = join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "Programs");
  const packaged = process.platform === "darwin"
    ? [join(home, "Applications", "Pideck.app"), "/Applications/Pideck.app"]
    : process.platform === "win32" ? [join(localPrograms, "Pideck", "Pideck.exe")] : [];
  for (const path of packaged) {
    const found = await packagedDesktop(path);
    if (found) return found;
  }
}

export async function launchDesktopTerminal(args: string[], dataDir: string): Promise<boolean> {
  if (!await hasSavedCredentials(dataDir)) return false;
  const app = await findDesktop();
  if (!app) return false;
  const childArgs = app.directory ? [app.directory] : [];
  childArgs.push(terminalAppFlag, terminalAppProfile + dataDir, "--", ...args);
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(?:ELECTRON_RUN_AS_NODE|ELECTRON_NO_ASAR|NODE_OPTIONS|NODE_PATH)$/i.test(name)) delete env[name];
  }
  await new Promise<void>((accept, reject) => {
    const child = spawn(app.executable, childArgs, { env, stdio: "inherit", windowsHide: true });
    const interrupt = () => { child.kill("SIGINT"); };
    const terminate = () => { child.kill("SIGTERM"); };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    child.once("error", reject);
    child.once("close", (code, signal) => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
      process.exitCode = code ?? (signal ? 128 + osConstants.signals[signal] : 1);
      accept();
    });
  });
  return true;
}
