import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { matchesShortcut, runApp } from "tui";
import type { CredentialStore } from "@earendil-works/pi-ai";
import { Workspace } from "./TerminalWorkspaceView";
import { createTerminalController } from "./controller";
import { launchDesktopTerminal } from "./desktop-launch";
import { createTerminalView } from "./renderer";
import { createTerminalWorkspace, defaultTerminalWorkspaceDirectory } from "./workspace";
import type { TerminalWorkspace } from "./workspace";
export { openTerminalCredentials } from "./credentials";

const help = `Usage: npm run start:tui -- [project-directory] [options]

  -p, --project <path>    Open a local project folder
  --trust                Register the specified folder as trusted without a prompt
  --session <id>          Open a session from the selected project
  --model <provider/id>   Choose a configured model
  --data-dir <path>       Use a different local workspace directory
  --env-only             Use environment credentials without unlocking saved connections
  -h, --help             Show usage

Tab changes focus. Use the wheel or arrow keys in the conversation to scroll.
Enter sends a message. Shift+Enter or Ctrl+J inserts a newline.
Escape closes an open workspace panel.
Ctrl+C closes the terminal client.
`;

const gracefulSignals = ["SIGINT", "SIGTERM"] as const;

function openTerminalView(view: Parameters<typeof runApp>[0]["view"], closePanel: () => boolean) {
  const previous = gracefulSignals.map(signal => process.listeners(signal));
  const terminal = runApp({ view, mouse: true, keys: key => matchesShortcut(key, "escape") && closePanel() });
  const immediateExitHandlers = gracefulSignals.map((signal, index) =>
    process.listeners(signal).filter(listener => !previous[index].includes(listener)));
  // tui restores the terminal and exits immediately for OS signals. The local
  // workspace needs time to close, so terminal.stop() handles that restore here.
  function removeImmediateExitHandlers() {
    gracefulSignals.forEach((signal, index) => {
      for (const listener of immediateExitHandlers[index]) process.off(signal, listener);
    });
  }
  removeImmediateExitHandlers();
  // Job-control resume rebinds tui's signal handlers.
  const resume = () => queueMicrotask(removeImmediateExitHandlers);
  process.on("SIGCONT", resume);
  return { terminal, dispose: () => process.off("SIGCONT", resume) };
}

async function chooseProject(workspace: TerminalWorkspace, input: string, trust: boolean, signal: AbortSignal) {
  const directory = await realpath(resolve(input));
  signal.throwIfAborted();
  if (trust) return workspace.addProject(directory);
  const projects = await workspace.invoke("project:list");
  const existing = projects.find(project => project.directory === directory);
  if (existing) return existing;

  const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  try {
    const reply = await prompt.question(
      `Trust ${JSON.stringify(directory)} and allow the agent to run commands there? [y/N] `,
      { signal },
    );
    if (!/^(?:y|yes)$/i.test(reply.trim())) return;
    return workspace.addProject(directory);
  } finally {
    prompt.close();
  }
}

export async function runTerminal(args: string[], options: {
  dataDir?: string;
  appVersion?: string;
  openCredentials?: () => Promise<CredentialStore>;
} = {}) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: "string", short: "p" },
      trust: { type: "boolean" },
      session: { type: "string" },
      model: { type: "string" },
      "data-dir": { type: "string" },
      "env-only": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }
  if (positionals.length > 1 || (positionals.length && values.project)) {
    throw new Error("Specify one project directory.");
  }
  const projectPath = values.project ?? positionals[0];
  if (values.trust && !projectPath) throw new Error("--trust requires a project directory.");
  if (values.model !== undefined && !/^[^/]+\/.+/.test(values.model)) {
    throw new Error("--model requires provider/id.");
  }
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("The terminal client requires Node.js 24 or newer.");
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run the terminal client from an interactive terminal.");
  }
  const dataDir = options.dataDir ?? (values["data-dir"] ? resolve(values["data-dir"]) : defaultTerminalWorkspaceDirectory());
  const openCredentials = values["env-only"] ? undefined : options.openCredentials;
  if (!values["env-only"] && !openCredentials && await launchDesktopTerminal(args, dataDir)) return;

  const cancellation = new AbortController();
  let signalExit: number | undefined;
  const interrupt = () => { signalExit = 130; cancellation.abort(); };
  const terminate = () => { signalExit = 143; cancellation.abort(); };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    const host = await createTerminalWorkspace({ dataDir, appVersion: options.appVersion, openCredentials });
    try {
      cancellation.signal.throwIfAborted();
      const project = projectPath ? await chooseProject(host, projectPath, values.trust === true, cancellation.signal) : undefined;
      if (projectPath && !project) return;
      const workspace = createTerminalController(host, {
        dataDir, projectId: project?.id, sessionId: values.session, modelKey: values.model,
      });
      try {
        await workspace.start();
        cancellation.signal.throwIfAborted();
        const view = createTerminalView(() => Workspace({ state: workspace.getState(), actions: workspace.actions }));
        const { terminal, dispose } = openTerminalView(view, workspace.actions.closePanel);
        let clock: ReturnType<typeof setInterval> | undefined;
        function redraw() {
          const { conversation, panel, run } = workspace.getState();
          const timing = conversation.view;
          if (!panel && run.showRunClock && timing?.runStartedAt !== undefined && timing.runEndedAt === undefined) {
            clock ??= setInterval(terminal.redraw, 1_000);
          } else if (clock) {
            clearInterval(clock);
            clock = undefined;
          }
          terminal.redraw();
        }
        const unsubscribe = workspace.subscribe(redraw);
        redraw();
        cancellation.signal.addEventListener("abort", terminal.stop, { once: true });
        try {
          process.exitCode = await terminal.done();
        } finally {
          cancellation.signal.removeEventListener("abort", terminal.stop);
          unsubscribe();
          clearInterval(clock);
          dispose();
        }
      } finally {
        await workspace.dispose();
      }
    } finally {
      await host.close();
    }
  } catch (error) {
    if (!cancellation.signal.aborted || !(error instanceof Error && error.name === "AbortError")) throw error;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    if (signalExit !== undefined) process.exitCode = signalExit;
  }
}

export async function startTerminal(args: string[]) {
  try {
    await runTerminal(args);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

if (!process.versions.electron && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startTerminal(process.argv.slice(2));
}
