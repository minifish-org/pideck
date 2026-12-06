import assert from "node:assert/strict";
import { fork, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { Runtime } from "../src/host/runtime.js";
import type { ChatView, HostEvent } from "../src/shared/api.js";
import { createTerminalWorkspace } from "../src/tui/workspace.js";
import { fauxRuntime, toolResponse, waitForView } from "./support/faux-runtime.js";

test("terminal and desktop host share a single Durable owner and the same persisted sessions", { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-terminal-"));
  const dataDir = join(directory, "data");
  const projectDir = join(directory, "project");
  const faux = fauxProvider({ models: [{ id: "terminal-test-model", input: ["text", "image"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  let desktop: Runtime | undefined;
  try {
    await mkdir(projectDir);
    terminal = await createTerminalWorkspace({ dataDir, models });
    await assert.rejects(createTerminalWorkspace({ dataDir, models }), /workspace is already open/);
    await assert.rejects(Runtime.open(dataDir, {}, models), /workspace is already open/);
    const contender = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { DatabaseSync } from "node:sqlite";
      const connection = new DatabaseSync(process.argv[1]);
      try { connection.exec("BEGIN EXCLUSIVE"); }
      catch (error) { process.exitCode = error.errcode === 5 ? 5 : 1; }
      finally { connection.close(); }
    `, join(dataDir, "workspace-owner.sqlite")], { timeout: 2_000 });
    assert.equal(contender.status, 5, contender.stderr?.toString());
    assert.deepEqual(await terminal.invoke("project:list"), []);
    const project = await terminal.addProject(projectDir);
    const other = await terminal.addProject(directory);
    const session = await terminal.invoke("session:create", { projectId: project.id, title: "Shared session" });
    const selection = { projectId: project.id, sessionId: session.id };
    const modelRef = { provider: model.provider, id: model.id };
    assert.ok((await terminal.invoke("model:list")).models.some(item => item.id === model.id && item.configured));
    await assert.rejects(terminal.invoke("chat:watch", { ...selection, projectId: other.id, subscriptionId: randomUUID() }), /Session not found/);

    const subscriptionId = randomUUID();
    const updates: Extract<HostEvent, { type: "chat:update" }>[] = [];
    const finished = Promise.withResolvers<ChatView>();
    terminal.onEvent(event => {
      if (event.type !== "chat:update" || event.subscriptionId !== subscriptionId) return;
      updates.push(event);
      if ("view" in event && event.view.status === "idle" && replyArrived(event.view)) finished.resolve(event.view);
    });
    await terminal.invoke("chat:watch", { ...selection, subscriptionId });
    const secretName = "PIDECK_TERMINAL_TEST_PROVIDER_SECRET";
    process.env[secretName] = "trusted-host-only";
    try {
      faux.setResponses([
        toolResponse("bash", { command: `test -z "$${secretName}" && printf terminal-tool-verified` }),
        fauxAssistantMessage("Terminal reply persisted."),
      ]);
      await terminal.invoke("chat:send", { ...selection, text: "Run the safe fixture command.", model: modelRef, thinking: "off" });
      const completed = await finished.promise;
      assert.ok(completed.messages.flatMap(message => message.blocks).some(
        block => block.type === "tool" && block.name === "bash" && block.output === "terminal-tool-verified",
      ));
    } finally {
      delete process.env[secretName];
    }
    assert.deepEqual(updates.map(update => update.sequence), updates.map((_update, index) => index + 1));
    assert.ok(updates.some(update => "view" in update && update.view.status === "running"));
    await terminal.invoke("chat:unwatch", { subscriptionId });
    await assert.rejects(terminal.invoke("chat:earlier", { ...selection, subscriptionId }), /watch is no longer active/);
    await terminal.close();
    await assert.rejects(terminal.invoke("project:list"), /closing/);

    desktop = await Runtime.open(dataDir, {}, models);
    await assert.rejects(createTerminalWorkspace({ dataDir, models }), /workspace is already open/);
    assert.equal((await desktop.listSessions(project.id))[0].id, session.id);
    const persisted = await waitForView(desktop, selection, replyArrived);
    assert.equal(persisted.status, "idle");
    assert.deepEqual(persisted.model, modelRef);
  } finally {
    await Promise.all([terminal?.close(), desktop?.close()]);
    await rm(directory, { recursive: true, force: true });
  }
});

test("the terminal and legacy desktop Metadata connections exclude one another", { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-legacy-owner-"));
  const metadataPath = join(directory, "workspace.sqlite");
  // This process deliberately omits the newly added workspace-owner.sqlite
  // lease and uses the legacy desktop's normal WAL schema startup.
  const legacy = `
    import { DatabaseSync } from "node:sqlite";
    const database = new DatabaseSync(process.argv[1]);
    try {
      database.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY); SELECT * FROM projects");
      if (process.send) {
        process.on("message", () => { database.close(); process.disconnect(); });
        process.send("ready");
      } else {
        database.close();
      }
    } catch (error) {
      database.close();
      process.exitCode = error.errcode === 5 ? 5 : 1;
    }
  `;
  const lookalike = ["--input-type=module", "-e", legacy, metadataPath];
  let old: ReturnType<typeof spawn> | undefined;
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  try {
    terminal = await createTerminalWorkspace({ dataDir: directory });
    const unavailable = spawnSync(process.execPath, lookalike, { timeout: 2_000 });
    assert.equal(unavailable.status, 5, unavailable.stderr?.toString());
    await terminal.close();

    old = spawn(process.execPath, lookalike, { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const [ready] = await once(old, "message", { signal: AbortSignal.timeout(3_000) });
    assert.equal(ready, "ready");
    await assert.rejects(createTerminalWorkspace({ dataDir: directory }), /workspace is already open/);
    const exited = once(old, "exit");
    old.send("close");
    assert.equal((await exited)[0], 0);
    terminal = await createTerminalWorkspace({ dataDir: directory });
    assert.deepEqual(await terminal.invoke("project:list"), []);
  } finally {
    old?.kill();
    await terminal?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a credential-less terminal leaves interrupted desktop work recoverable", { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-terminal-recovery-"));
  const dataDir = join(directory, "data");
  const projectDir = join(directory, "project");
  const fixture = fauxRuntime(dataDir);
  let runtime: Runtime | undefined;
  let child: ReturnType<typeof fork> | undefined;
  try {
    await mkdir(projectDir);
    runtime = await fixture.open();
    const project = runtime.addProject(projectDir);
    const session = await runtime.createSession(project.id);
    const selection = { projectId: project.id, sessionId: session.id };
    await runtime.close();
    const requestId = randomUUID();
    child = fork(fileURLToPath(new URL("./support/crash-generation.ts", import.meta.url)), [
      dataDir, project.id, session.id, requestId,
    ], { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const [running] = await once(child, "message", { signal: AbortSignal.timeout(8_000) });
    assert.equal(running, "in-flight");
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;

    await assert.rejects(createTerminalWorkspace({ dataDir }), /unfinished work that needs .*pideck-test-model/);

    fixture.faux.setResponses([fauxAssistantMessage("Recovered with the original connection.")]);
    runtime = await fixture.open();
    const recovered = await waitForView(runtime, selection, view =>
      view.status === "idle" && view.messages.some(message => message.blocks.some(
        block => block.type === "text" && block.text === "Recovered with the original connection.",
      )));
    assert.equal(recovered.messages.filter(message => message.requestId === requestId).length, 1);
    assert.equal(recovered.runOutcome, undefined);
    assert.equal(fixture.faux.state.callCount, 1);
  } finally {
    child?.kill("SIGKILL");
    await runtime?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a credential-less terminal can still read a session with an idle retained queue", { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-terminal-retained-"));
  const dataDir = join(directory, "data");
  const fixture = fauxRuntime(dataDir);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let runtime: Runtime | undefined;
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  try {
    runtime = await fixture.open();
    const project = runtime.addProject(directory);
    const session = await runtime.createSession(project.id);
    const selection = { projectId: project.id, sessionId: session.id };
    fixture.faux.setResponses([async () => {
      entered.resolve();
      await release.promise;
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Invalid credentials" });
    }]);
    await runtime.send(fixture.input(selection, "Fail the fixture run."));
    await entered.promise;
    await runtime.send({ ...fixture.input(selection, "Keep this follow-up."), delivery: "follow-up" });
    release.resolve();
    const failed = await waitForView(runtime, selection, view => view.status === "idle" && Boolean(view.error));
    assert.equal(failed.queued?.length, 1);
    await runtime.close();

    terminal = await createTerminalWorkspace({ dataDir });
    const first = Promise.withResolvers<ChatView>();
    terminal.onEvent(event => {
      if (event.type === "chat:update" && "view" in event) first.resolve(event.view);
    });
    await terminal.invoke("chat:watch", { ...selection, subscriptionId: "retained-queue" });
    assert.deepEqual((await first.promise).queued, failed.queued);
  } finally {
    release.resolve();
    await terminal?.close();
    await runtime?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

function replyArrived(view: ChatView): boolean {
  return view.messages.some(message => message.role === "assistant" && message.blocks.some(
    block => block.type === "text" && block.text === "Terminal reply persisted.",
  ));
}
