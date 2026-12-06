import assert from "node:assert/strict";
import { fork, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { credentialFileName, openWorkspaceCredentials } from "../src/host/credentials-file.js";
import { Runtime } from "../src/host/runtime.js";
import type { ChatView, HostEvent } from "../src/shared/api.js";
import { createTerminalWorkspace } from "../src/tui/workspace.js";
import { createTerminalController } from "../src/tui/controller.js";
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

    const committed = (await finished.promise).messages.find(message => message.role === "user" && message.entryId !== undefined);
    assert.ok(committed?.entryId !== undefined);
    const branch = await terminal.invoke("chat:fork", { ...selection, entryId: committed.entryId });
    assert.deepEqual(await terminal.invoke("session:remove", selection), {
      blockingBranches: [{ id: branch.id, title: branch.title }],
    });
    assert.deepEqual(await terminal.invoke("session:remove", { ...selection, sessionId: branch.id }), {
      sessionIds: [branch.id],
    });
    assert.deepEqual((await terminal.invoke("session:list", { projectId: project.id })).map(item => item.id), [session.id]);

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

test("terminal uses the workspace credential file by default and skips it in environment-only mode", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-terminal-credentials-"));
  const oldKey = process.env.DEEPSEEK_API_KEY;
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  try {
    delete process.env.DEEPSEEK_API_KEY;
    const saved = await openWorkspaceCredentials(dataDir);
    await saved.modify("deepseek", async () => ({ type: "api_key", key: "fixture-deepseek-key" }));
    await saved.close();

    terminal = await createTerminalWorkspace({ dataDir });
    const passive = await terminal.invoke("model:list");
    assert.equal(passive.savedConnectionsPending, true);
    assert.ok(!passive.models.some(model => model.provider === "deepseek" && model.configured));
    const active = await terminal.invoke("model:list", { useSaved: true });
    assert.equal(active.savedConnectionsPending, false);
    assert.ok(active.models.some(model => model.provider === "deepseek" && model.configured));
    await terminal.close();

    await writeFile(join(dataDir, credentialFileName), "not a credential record");
    terminal = await createTerminalWorkspace({ dataDir });
    await assert.rejects(terminal.invoke("model:list", { useSaved: true }), /credentials/i);
    await terminal.close();

    process.env.DEEPSEEK_API_KEY = "fixture-environment-key";
    terminal = await createTerminalWorkspace({ dataDir, envOnly: true });
    const env = await terminal.invoke("model:list", { useSaved: true });
    assert.equal(env.savedConnectionsPending, false);
    assert.ok(env.models.some(model => model.provider === "deepseek" && model.configured));
  } finally {
    if (oldKey !== undefined) process.env.DEEPSEEK_API_KEY = oldKey;
    else delete process.env.DEEPSEEK_API_KEY;
    await terminal?.close();
    await rm(dataDir, { recursive: true, force: true });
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

test("terminal project removal confirms the exact scope, stops active branch work and preserves other projects", {
  timeout: 15_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-terminal-project-removal-"));
  const dataDir = join(directory, "data");
  const projectDir = join(directory, "remove-this");
  const otherDir = join(directory, "keep-this");
  const faux = fauxProvider({ models: [{ id: "remove-fixture-model", input: ["text"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  function message(selection: { projectId: string; sessionId: string }, text: string) {
    return { ...selection, model: { provider: model.provider, id: model.id }, thinking: "off" as const, text };
  }
  let runtime: Runtime | undefined;
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  let controller: ReturnType<typeof createTerminalController> | undefined;
  try {
    await Promise.all([mkdir(projectDir), mkdir(otherDir)]);
    await writeFile(join(projectDir, "retained.txt"), "project files belong to the user");
    runtime = await Runtime.open(dataDir, {}, models);
    const other = runtime.addProject(otherDir);
    const survivor = await runtime.createSession(other.id, "Independent session");
    const otherScope = { projectId: other.id, draftId: survivor.id };
    runtime.writeDraft({ ...otherScope, draft: { text: "Other project draft" } });
    const project = runtime.addProject(projectDir);
    const parent = await runtime.createSession(project.id, "Parent");
    const selection = { projectId: project.id, sessionId: parent.id };
    faux.setResponses([fauxAssistantMessage("Ready to branch.")]);
    await runtime.send(message(selection, "Set up the branch."));
    const view = await waitForView(runtime, selection, state => state.status === "idle" && state.messages.some(item => item.role === "assistant"));
    const entry = view.messages.find(item => item.role === "user")?.entryId;
    assert.ok(entry !== undefined);
    const branch = await runtime.fork(selection, entry);
    await runtime.close();

    terminal = await createTerminalWorkspace({ dataDir, models });
    controller = createTerminalController(terminal, { dataDir, projectId: project.id, sessionId: branch.id });
    await controller.start();
    const { actions, getState } = controller;
    const survivorSelection = { projectId: other.id, sessionId: survivor.id, subscriptionId: randomUUID() };
    await terminal.invoke("chat:watch", survivorSelection);
    const branchSelection = { projectId: project.id, sessionId: branch.id };
    faux.setResponses([toolResponse("bash", { command: 'printf "%s\\n" "$$" > removal-pid; echo removal-fixture-running; sleep 20' })]);
    const observed = Promise.withResolvers<void>();
    const unsubscribe = controller.subscribe(() => {
      if (getState().conversation.view?.messages.some(item => item.blocks.some(
        block => block.type === "tool" && block.status === "running" && block.output?.includes("removal-fixture-running"),
      ))) observed.resolve();
    });
    try {
      await terminal.invoke("chat:send", message(branchSelection, "Run until the project is removed."));
      await observed.promise;
    } finally { unsubscribe(); }
    const pid = Number(await readFile(join(projectDir, "removal-pid"), "utf8"));
    actions.setDraft("This draft belongs to the removed project");

    await actions.openPanel("project-remove");
    assert.equal(getState().panel?.removal?.sessionCount, 2);
    assert.equal(actions.closePanel(), true);
    await actions.submitProjectRemoval();
    assert.equal(getState().project?.id, project.id);

    await actions.openPanel("project-remove");
    const added = await terminal.invoke("session:create", { projectId: project.id, title: "Changed confirmation" });
    await actions.submitProjectRemoval();
    assert.match(getState().panel?.error ?? "", /affected sessions changed/i);
    assert.ok((await terminal.invoke("session:list", { projectId: project.id })).some(item => item.id === added.id));
    await actions.openPanel("project-remove");
    assert.equal(getState().panel?.removal?.sessionCount, 3);
    await actions.submitProjectRemoval();

    assert.equal(getState().project?.id, other.id);
    assert.equal(getState().session?.id, survivor.id);
    assert.equal(getState().draft.text, "Other project draft");
    assert.equal(getState().panel, undefined);
    assert.deepEqual(await terminal.invoke("draft:list"), [{ ...otherScope, draft: { text: "Other project draft" } }]);
    await terminal.invoke("chat:earlier", survivorSelection);
    await assert.rejects(terminal.invoke("session:list", { projectId: project.id }), /project not found/i);
    if (process.platform !== "win32") assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(await readFile(join(projectDir, "retained.txt"), "utf8"), "project files belong to the user");
  } finally {
    await controller?.dispose();
    await Promise.all([terminal?.close(), runtime?.close()]);
    await rm(directory, { recursive: true, force: true });
  }
});

test("desktop and terminal share migrated draft images, latest edits and clears", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-shared-draft-store-"));
  const fixture = fauxRuntime(dataDir);
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  let desktop: Runtime | undefined;
  try {
    desktop = await fixture.open();
    const project = desktop.addProject(dataDir);
    const ref = { projectId: project.id, draftId: "draft", key: randomUUID() };
    const draftScope = { projectId: ref.projectId, draftId: ref.draftId };
    const staleSession = await desktop.createSession(project.id);
    const clearedScope = { projectId: project.id, draftId: staleSession.id };
    desktop.writeDraft({ ...clearedScope, draft: null });
    const terminalImageSession = await desktop.createSession(project.id);
    const terminalImageRef = { projectId: project.id, draftId: terminalImageSession.id, key: randomUUID() };
    const terminalConflictRef = { ...ref, key: randomUUID() };
    const overflowSession = await desktop.createSession(project.id);
    const overflowRef = { projectId: project.id, draftId: overflowSession.id, key: randomUUID() };
    const overflowOther = { ...overflowRef, key: randomUUID() };
    await desktop.close();

    // Seed the exact old layout without invoking the new snapshot writer.
    const legacyImages = [{ name: "legacy.png", mimeType: "image/png" as const, data: "AA==" }];
    const database = new DatabaseSync(join(dataDir, "workspace.sqlite"));
    database.prepare("INSERT INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)")
      .run(ref.projectId, ref.draftId, ref.key, JSON.stringify(legacyImages));
    database.prepare("INSERT INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)")
      .run(terminalImageRef.projectId, terminalImageRef.draftId, `terminal:${terminalImageRef.key}`, JSON.stringify(legacyImages));
    const secondImages = [{ name: "other-client.png", mimeType: "image/png" as const, data: "AQ==" }];
    database.prepare("INSERT INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)")
      .run(ref.projectId, ref.draftId, `terminal:${terminalConflictRef.key}`, JSON.stringify(secondImages));
    const overflowImages = Array.from({ length: 4 }, (_unused, index) => ({ ...legacyImages[0], name: `legacy-${index}.png` }));
    database.prepare("INSERT INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)")
      .run(overflowRef.projectId, overflowRef.draftId, overflowRef.key, JSON.stringify(overflowImages));
    database.prepare("INSERT INTO draft_images (projectId, draftId, key, images) VALUES (?, ?, ?, ?)")
      .run(overflowRef.projectId, overflowRef.draftId, `terminal:${overflowOther.key}`, JSON.stringify(secondImages));
    database.close();
    const legacyDesktop = { ...draftScope, draft: { text: "Desktop unsent", attachmentsKey: ref.key } };
    desktop = await fixture.open();
    const overflowScope = { projectId: overflowRef.projectId, draftId: overflowRef.draftId };
    desktop.importDrafts({ source: "desktop", items: [
      legacyDesktop, { ...overflowScope, draft: { text: "", attachmentsKey: overflowRef.key } },
    ] });
    await desktop.close();

    terminal = await createTerminalWorkspace({ dataDir });
    const legacyTerminal = { ...draftScope, draft: { text: "Terminal unsent", attachmentsKey: terminalConflictRef.key } };
    const terminalImage = { projectId: terminalImageRef.projectId, draftId: terminalImageRef.draftId,
      draft: { text: "", attachmentsKey: terminalImageRef.key } };
    await terminal.invoke("draft:import", { source: "terminal", items: [
      legacyTerminal, terminalImage, { ...clearedScope, draft: { text: "Previously cleared" } },
      { ...overflowScope, draft: { text: "", attachmentsKey: overflowOther.key } },
    ] });
    const migrated = await terminal.invoke("draft:list");
    assert.deepEqual(new Set(migrated.map(item => item.draft.text)),
      new Set(["Desktop unsent\n\nTerminal unsent", ""]));
    const combinedKey = migrated.find(item => item.draftId === draftScope.draftId)?.draft.attachmentsKey;
    assert.ok(combinedKey && combinedKey !== ref.key && combinedKey !== terminalConflictRef.key);
    const combinedRef = { ...ref, key: combinedKey };
    assert.deepEqual(await terminal.invoke("draft:images-read", combinedRef), [...legacyImages, ...secondImages]);
    assert.equal(migrated.find(item => item.draftId === overflowRef.draftId)?.draft.attachmentsKey, overflowRef.key);
    assert.deepEqual(await terminal.invoke("draft:images-read", overflowRef), overflowImages);
    assert.deepEqual(await terminal.invoke("draft:images-read", overflowOther), secondImages);
    const latest = { ...draftScope, draft: { text: "Terminal latest", attachmentsKey: combinedKey, thinking: "high" as const } };
    await terminal.invoke("draft:write", latest);
    await terminal.close();

    desktop = await fixture.open();
    assert.deepEqual(desktop.listDrafts().find(item => item.draftId === latest.draftId), latest);
    assert.deepEqual(desktop.readDraftImages(terminalImageRef), legacyImages);
    assert.deepEqual(desktop.readDraftImages(combinedRef), [...legacyImages, ...secondImages]);
    desktop.writeDraft({ ...draftScope, draft: null });
    desktop.writeDraft({ projectId: terminalImageRef.projectId, draftId: terminalImageRef.draftId, draft: null });
    desktop.writeDraft({ ...overflowScope, draft: null });
    await desktop.close();
    terminal = await createTerminalWorkspace({ dataDir });
    await terminal.invoke("draft:import", { source: "terminal", items: [legacyTerminal] });
    assert.deepEqual(await terminal.invoke("draft:list"), []);
    await assert.rejects(terminal.invoke("draft:images-read", combinedRef), /unavailable/);
  } finally {
    await Promise.all([terminal?.close(), desktop?.close()]);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("terminal migration backs up legacy drafts superseded by an existing canonical edit", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-terminal-draft-backup-"));
  const fixture = fauxRuntime(dataDir);
  let desktop: Runtime | undefined;
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  let controller: ReturnType<typeof createTerminalController> | undefined;
  try {
    desktop = await fixture.open();
    const project = desktop.addProject(dataDir);
    desktop.writeDraft({ projectId: project.id, draftId: "draft", draft: { text: "Canonical desktop draft" } });
    await desktop.close();
    const uiFile = join(dataDir, "terminal-ui.json");
    const original = JSON.stringify({ preferences: { projectId: project.id },
      drafts: { [project.id]: { draft: { text: "Older terminal draft", attachmentsKey: randomUUID() } } } });
    await writeFile(uiFile, original);

    terminal = await createTerminalWorkspace({ dataDir });
    controller = createTerminalController(terminal, { dataDir });
    await controller.start();
    assert.equal(controller.getState().draft.text, "Canonical desktop draft");
    assert.equal((await readFile(uiFile + ".legacy-drafts", "utf8")), original);
    assert.equal(JSON.parse(await readFile(uiFile, "utf8")).drafts, undefined);
  } finally {
    await controller?.dispose();
    await Promise.all([terminal?.close(), desktop?.close()]);
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a desktop queue edit reattaches in terminal and preserves the next revision for desktop", { timeout: 10_000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-shared-queue-draft-"));
  const faux = fauxProvider({ models: [{ id: "shared-draft-model", input: ["text"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const { provider, id } = faux.getModel();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let desktop: Runtime | undefined;
  let terminal: Awaited<ReturnType<typeof createTerminalWorkspace>> | undefined;
  let controller: ReturnType<typeof createTerminalController> | undefined;
  try {
    desktop = await Runtime.open(dataDir, {}, models);
    const project = desktop.addProject(dataDir);
    const session = await desktop.createSession(project.id);
    const selection = { projectId: project.id, sessionId: session.id };
    const scope = { projectId: project.id, draftId: session.id };
    const modelInput = { ...selection, model: { provider, id }, thinking: "off" as const };
    faux.setResponses([async () => {
      entered.resolve();
      await release.promise;
      return fauxAssistantMessage("First run settled.");
    }]);
    await desktop.send({ ...modelInput, text: "Original run", requestId: randomUUID() });
    await entered.promise;
    await desktop.send({ ...modelInput, text: "Original queued text", requestId: randomUUID(), delivery: "follow-up" });
    const queued = await waitForView(desktop, selection, view => view.queued?.length === 1);
    const edit = { ...selection, id: queued.queued![0].id, token: randomUUID() };
    const draft = { text: "Regular unsent draft", queueEdit: { id: edit.id, token: edit.token,
      text: "Edited in desktop", original: "Original queued text", hasImages: false } };
    desktop.writeDraft({ ...scope, draft });
    await desktop.startQueueEdit(edit, 33);
    release.resolve();
    await waitForView(desktop, selection, view => view.status === "idle" && view.queued?.[0].editing === true);
    await desktop.detachQueueEdits(33);
    await desktop.close();

    terminal = await createTerminalWorkspace({ dataDir, models });
    controller = createTerminalController(terminal, { dataDir, projectId: project.id, sessionId: session.id });
    await controller.start();
    for (let attempt = 0; attempt < 100 && controller.getState().scope?.queueReady !== edit.token; attempt++) await delay(10);
    assert.equal(controller.getState().scope?.queueReady, edit.token);
    assert.equal(controller.getState().draft.queueEdit?.text, "Edited in desktop");
    controller.actions.setDraft("Edited again in terminal");
    await controller.dispose();
    await terminal.close();

    desktop = await Runtime.open(dataDir, {}, models);
    assert.deepEqual(desktop.listDrafts(), [{ ...scope, draft: { ...draft,
      queueEdit: { ...draft.queueEdit, text: "Edited again in terminal" } } }]);
    assert.equal((await desktop.startQueueEdit(edit, 34)).token, edit.token);
  } finally {
    release.resolve();
    await controller?.dispose();
    await Promise.all([terminal?.close(), desktop?.close()]);
    await rm(dataDir, { recursive: true, force: true });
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
