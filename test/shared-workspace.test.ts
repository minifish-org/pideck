import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ChatView, Command, Commands, HostEvent, ModelOption, Pideck, Project, Session } from "../src/shared/api";
import { createTerminalController } from "../src/tui/controller";
import { composerState, editDraftText, sendDraft } from "../src/ui/chat-actions";
import { newSessionDraft } from "../src/ui/draft";
import { createWorkspace } from "../src/ui/workspace";

const project: Project = { id: "project", name: "Project", directory: "/example", createdAt: 0 };
const session = (id: string): Session => ({ id, projectId: project.id, title: id, createdAt: 0, updatedAt: 0 });
const model: ModelOption = { id: "model", provider: "provider", name: "Model", providerName: "Provider", configured: true, supportsImages: false, thinking: ["off"] };

function fixture(items: Session[], override: (command: Command, payload: unknown) => Promise<unknown> | undefined,
  models: ModelOption[] = [model], view: ChatView = { messages: [], status: "idle" },
) {
  const listeners = new Set<(event: HostEvent) => void>();
  const commands: Command[] = [];
  const api: Pideck = {
    platform: "test",
    async invoke<C extends Command>(command: C,
      ...[payload]: undefined extends Commands[C][0] ? [Commands[C][0]?] : [Commands[C][0]]
    ): Promise<Commands[C][1]> {
      commands.push(command);
      const overridden = override(command, payload);
      if (overridden !== undefined) return await overridden as Commands[C][1];
      if (command === "chat:watch") {
        const { projectId, sessionId, subscriptionId } = payload as Commands["chat:watch"][0];
        for (const listener of listeners) listener({ type: "chat:update", projectId, sessionId, subscriptionId,
          sequence: 1, view });
      }
      const result = command === "project:list" ? [project] : command === "session:list" ? items
        : command === "model:list" ? { models, savedConnectionsPending: false } : undefined;
      return result as Commands[C][1];
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return { api, commands };
}

test("opening a shared workspace draft persists a session only after the first message", async () => {
  const prior = session("prior");
  const result = Promise.withResolvers<Session>();
  const { api, commands } = fixture([prior], command => command === "chat:start" ? result.promise : undefined);
  const workbench = createWorkspace(api);
  const { actions, getState } = workbench;
  await actions.refreshProjects();
  await actions.refreshSessions();
  actions.openDraft(project.id);
  assert.equal(getState().session, undefined);
  assert.deepEqual(getState().sessions, [prior]);
  const updateDraft = (change: Parameters<typeof actions.updateDraft>[2]) =>
    actions.updateDraft(project.id, newSessionDraft, change);
  updateDraft(draft => editDraftText(draft, "first message"));
  const { draft } = getState();
  const sending = sendDraft({ api, projectId: project.id, draft, updateDraft,
    composer: composerState({ connected: true, models: [model], view: null, draft }), onStarted: actions.attachStartedSession });
  const requestId = getState().draft.attempt?.requestId;
  assert.ok(requestId);
  updateDraft(draft => editDraftText(draft, "next draft"));
  result.resolve(session(requestId));
  await sending;
  assert.equal(commands.includes("session:create"), false);
  assert.equal(getState().session?.id, requestId);
  assert.equal(getState().draft.text, "next draft");
});

test("terminal send failures remain with their originating draft after switching, and drafts reopen", async () => {
  const failed = Promise.withResolvers<void>();
  const { api } = fixture([session("A"), session("B")], command => command === "chat:send" ? failed.promise : undefined);
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-shared-workspace-"));
  let terminal = createTerminalController(api, { dataDir });
  try {
    await terminal.start();
    terminal.actions.setDraft("send from A");
    const sending = terminal.actions.send();
    terminal.actions.selectSession("B");
    terminal.actions.setDraft("draft in B");
    failed.reject(new Error("Failed only in A"));
    await sending;
    assert.equal(terminal.getState().draft.error, undefined);
    assert.equal(terminal.getState().draft.text, "draft in B");
    terminal.actions.selectSession("A");
    assert.equal(terminal.getState().draft.error, "Failed only in A");
    assert.equal(terminal.getState().draft.text, "send from A");
    terminal.actions.selectSession("B");
    terminal.dispose();
    terminal = createTerminalController(api, { dataDir });
    await terminal.start();
    assert.equal(terminal.getState().session?.id, "B");
    assert.equal(terminal.getState().draft.text, "draft in B");
  } finally {
    terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("an explicit TUI model overrides an idle restored session before the next send", async () => {
  const requested = { ...model, provider: "other", id: "requested" };
  let sent: Commands["chat:send"][0] | undefined;
  const { api } = fixture([session("restored")], (command, payload) => {
    if (command !== "chat:send") return;
    sent = payload as Commands["chat:send"][0];
    return Promise.resolve();
  }, [model, requested], { status: "idle", messages: [], model });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-model-override-"));
  const terminal = createTerminalController(api, { dataDir, sessionId: "restored", modelKey: "other/requested" });
  try {
    await terminal.start();
    assert.equal(terminal.getState().composer.model, requested);
    terminal.actions.setDraft("send using the explicit provider");
    await terminal.actions.send();
    assert.deepEqual(sent?.model, { provider: requested.provider, id: requested.id });
  } finally {
    terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a different explicit provider cannot queue input to the current running model", async () => {
  const requested = { ...model, provider: "other", id: "requested" };
  const { api, commands } = fixture([session("running")], () => undefined, [model, requested],
    { status: "running", messages: [], model });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-running-override-"));
  const terminal = createTerminalController(api, { dataDir, sessionId: "running", modelKey: "other/requested" });
  try {
    await terminal.start();
    assert.equal(terminal.getState().composer.model, model);
    terminal.actions.setDraft("wait for the explicit provider");
    await terminal.actions.send();
    assert.equal(commands.includes("chat:send"), false);
    assert.match(terminal.getState().error ?? "", /current run to finish/);
  } finally {
    terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("explicit unavailable session or model options fail startup instead of falling back", async () => {
  const { api } = fixture([session("restored")], () => undefined, [model], { status: "idle", messages: [], model });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-invalid-workspace-selection-"));
  try {
    for (const [options, error] of [
      [{ sessionId: "missing" }, /Session not found/],
      [{ modelKey: "other/missing" }, /Model other\/missing is not configured/],
    ] as const) {
      const terminal = createTerminalController(api, { dataDir, ...options });
      try { await assert.rejects(terminal.start(), error); }
      finally { terminal.dispose(); }
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
