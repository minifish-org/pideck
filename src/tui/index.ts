import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { matchesShortcut, runApp } from "tui";
import { Workspace } from "./TerminalWorkspaceView";
import { createTerminalController } from "./controller";
import { createTerminalView } from "./renderer";
import { createTerminalWorkspace, defaultTerminalWorkspaceDirectory } from "./workspace";

const help = `Usage: npm run start:tui -- [project-directory] [options]

  -p, --project <path>    Select a saved project by directory
  --session <id>          Open a session from the selected project
  --model <provider/id>   Choose a configured model
  --data-dir <path>       Use a different local workspace directory
  --env-only             Use environment credentials without reading the saved credentials file
  -h, --help             Show usage

Choose Add project in the TUI to register a new directory.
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

async function runTerminal(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: "string", short: "p" },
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
  if (positionals.length > 1 || (positionals.length && values.project !== undefined)) {
    throw new Error("Specify one project directory.");
  }
  const projectPath = values.project ?? positionals[0];
  if (values.model !== undefined && !/^[^/]+\/.+/.test(values.model)) {
    throw new Error("--model requires provider/id.");
  }
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("The terminal client requires Node.js 24 or newer.");
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run the terminal client from an interactive terminal.");
  }
  const dataDir = values["data-dir"] ? resolve(values["data-dir"]) : defaultTerminalWorkspaceDirectory();

  const cancellation = new AbortController();
  let signalExit: number | undefined;
  const interrupt = () => { signalExit = 130; cancellation.abort(); };
  const terminate = () => { signalExit = 143; cancellation.abort(); };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    const host = await createTerminalWorkspace({ dataDir, envOnly: values["env-only"] });
    try {
      cancellation.signal.throwIfAborted();
      let projectId: string | undefined;
      if (projectPath !== undefined) {
        const directory = await realpath(projectPath).catch(() => undefined);
        cancellation.signal.throwIfAborted();
        const project = directory && (await host.invoke("project:list")).find(item => item.directory === directory);
        if (!project) throw new Error("Project is not in this workspace. Open Pideck and choose Add project.");
        projectId = project.id;
      }
      const workspace = createTerminalController(host, {
        dataDir, projectId, sessionId: values.session, modelKey: values.model,
      });
      try {
        await workspace.start();
        cancellation.signal.throwIfAborted();
        const view = createTerminalView(columns => {
          workspace.actions.setViewport(columns);
          return Workspace({ state: workspace.getState(), actions: workspace.actions });
        });
        const { terminal, dispose } = openTerminalView(view, workspace.actions.closeChangesOnEscape);
        let clock: ReturnType<typeof setInterval> | undefined;
        function redraw() {
          const { conversation, run } = workspace.getState();
          const timing = conversation.view;
          if (run.showRunClock && timing?.runStartedAt !== undefined && timing.runEndedAt === undefined) {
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startTerminal(process.argv.slice(2));
}
