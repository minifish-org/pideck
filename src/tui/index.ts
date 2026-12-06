import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { runApp } from "tui";
import { Workspace } from "../ui/WorkspaceView";
import { createTerminalController } from "./controller";
import { createTerminalView } from "./renderer";
import { createTerminalWorkspace, defaultTerminalWorkspaceDirectory } from "./workspace";
import type { TerminalWorkspace } from "./workspace";

const help = `Usage: npm run start:tui -- [project-directory] [options]

  -p, --project <path>    Open a local project folder
  --trust                Register the specified folder as trusted without a prompt
  --session <id>          Open a session from the selected project
  --model <provider/id>   Choose a configured model
  --data-dir <path>       Use a different local workspace directory
  -h, --help             Show usage

Tab changes focus. Use the wheel or arrow keys in the conversation to scroll.
Enter sends a message. Shift+Enter or Ctrl+J inserts a newline.
Ctrl+C closes the terminal client.
`;

const gracefulSignals = ["SIGINT", "SIGTERM"] as const;

function runTerminal(view: Parameters<typeof runApp>[0]["view"]) {
  const previous = gracefulSignals.map(signal => process.listeners(signal));
  const terminal = runApp({ view, mouse: true });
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

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: "string", short: "p" },
      trust: { type: "boolean" },
      session: { type: "string" },
      model: { type: "string" },
      "data-dir": { type: "string" },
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

  const cancellation = new AbortController();
  let signalExit: number | undefined;
  const interrupt = () => { signalExit = 130; cancellation.abort(); };
  const terminate = () => { signalExit = 143; cancellation.abort(); };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    const dataDir = values["data-dir"] ? resolve(values["data-dir"]) : defaultTerminalWorkspaceDirectory();
    const host = await createTerminalWorkspace({ dataDir });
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
        const { terminal, dispose } = runTerminal(view);
        const unsubscribe = workspace.subscribe(terminal.redraw);
        cancellation.signal.addEventListener("abort", terminal.stop, { once: true });
        try {
          process.exitCode = await terminal.done();
        } finally {
          cancellation.signal.removeEventListener("abort", terminal.stop);
          unsubscribe();
          dispose();
        }
      } finally {
        workspace.dispose();
      }
    } finally {
      await host.close();
    }
  } catch (error) {
    if (!cancellation.signal.aborted) throw error;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    if (signalExit !== undefined) process.exitCode = signalExit;
  }
}

await main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
