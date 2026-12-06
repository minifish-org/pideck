import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ChatView, Command, Commands, HostEvent, ModelOption, Pideck, Project, Session, StoredDraftItem } from "../src/shared/api";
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
  const drafts = new Map<string, StoredDraftItem>();
  const api: Pideck = {
    platform: "test",
    async invoke<C extends Command>(command: C,
      ...[payload]: undefined extends Commands[C][0] ? [Commands[C][0]?] : [Commands[C][0]]
    ): Promise<Commands[C][1]> {
      commands.push(command);
      const overridden = override(command, payload);
      if (overridden !== undefined) return await overridden as Commands[C][1];
      if (command === "draft:write") {
        const { projectId, draftId, draft } = payload as Commands["draft:write"][0];
        const key = `${projectId}/${draftId}`;
        if (draft) drafts.set(key, { projectId, draftId, draft });
        else drafts.delete(key);
      }
      if (command === "chat:watch") {
        const { projectId, sessionId, subscriptionId } = payload as Commands["chat:watch"][0];
        for (const listener of listeners) listener({ type: "chat:update", projectId, sessionId, subscriptionId,
          sequence: 1, view });
      }
      const result = command === "project:list" ? [project] : command === "session:list" ? items
        : command === "model:list" ? { models, savedConnectionsPending: false }
        : command === "draft:list" ? [...drafts.values()] : undefined;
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
    const focusInB = terminal.getState().focusComposer;
    failed.reject(new Error("Failed only in A"));
    await sending;
    assert.equal(terminal.getState().draft.error, undefined);
    assert.equal(terminal.getState().draft.text, "draft in B");
    assert.equal(terminal.getState().focusComposer, focusInB);
    assert.equal(terminal.getState().scrollToLatest, undefined);
    terminal.actions.selectSession("A");
    assert.equal(terminal.getState().draft.error, "Failed only in A");
    assert.equal(terminal.getState().draft.text, "send from A");
    terminal.actions.selectSession("B");
    await terminal.dispose();
    terminal = createTerminalController(api, { dataDir });
    await terminal.start();
    assert.equal(terminal.getState().session?.id, "B");
    assert.equal(terminal.getState().draft.text, "draft in B");
  } finally {
    await terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("terminal focus follows the active draft and accepted sends request the latest transcript", async () => {
  const items = [session("A"), session("B")];
  const otherProject = { ...project, id: "other-project" };
  const pendingWatch = Promise.withResolvers<void>();
  const { api } = fixture(items, (command, payload) => {
    if (command === "project:list") return Promise.resolve([project, otherProject]);
    if (command === "session:list" && (payload as Commands["session:list"][0]).projectId === otherProject.id) {
      return Promise.resolve([]);
    }
    if (command === "chat:watch" && (payload as Commands["chat:watch"][0]).sessionId === "B") {
      return pendingWatch.promise;
    }
    if (command === "chat:start") {
      const created = session((payload as Commands["chat:start"][0]).requestId);
      items.unshift(created);
      return Promise.resolve(created);
    }
  });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-terminal-focus-"));
  const terminal = createTerminalController(api, { dataDir });
  const { getState, actions } = terminal;
  try {
    await terminal.start();
    const firstFocus = getState().focusComposer;
    assert.ok(firstFocus);

    actions.setDraft("first reply");
    assert.equal(getState().focusComposer, firstFocus);
    await actions.send();
    const firstScroll = getState().scrollToLatest;
    assert.ok(firstScroll);
    assert.ok(getState().focusComposer! > firstFocus);

    actions.setToolExpanded("tool-call", false);
    const beforeSessionSwitch = getState().focusComposer!;
    actions.selectSession("B");
    assert.equal(getState().loading, true);
    assert.ok(getState().focusComposer! > beforeSessionSwitch);
    assert.equal(getState().toolDisclosure.has("tool-call"), false);
    assert.equal(getState().scrollToLatest, undefined);
    actions.selectSession("A");
    assert.equal(getState().toolDisclosure.get("tool-call"), false);

    const beforeProjectSwitch = getState().focusComposer!;
    const newProject = actions.selectProject(otherProject.id);
    assert.equal(getState().focusComposer, undefined);
    await newProject;
    assert.ok(getState().focusComposer! > beforeProjectSwitch);
    await actions.selectProject(project.id);

    const beforeNewSession = getState().focusComposer!;
    actions.newSession();
    assert.ok(getState().focusComposer! > beforeNewSession);
    actions.setDraft("new conversation");
    const newDraftFocus = getState().focusComposer!;
    actions.selectSession("B");
    actions.newSession();
    assert.equal(getState().draft.text, "new conversation");
    assert.ok(getState().focusComposer! > newDraftFocus);

    await actions.send();
    assert.equal(getState().session?.id, items[0].id);
    assert.ok(getState().scrollToLatest! > firstScroll);
  } finally {
    await terminal.dispose();
    pendingWatch.resolve();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("terminal session operations keep their origin and honor blocked deletion", async () => {
  const initial = session("Source");
  const branch = { ...session("Branch"), parentSessionId: initial.id, forkEntryId: 12 };
  const items = [initial];
  let blocked = true;
  const { api } = fixture(items, (command, payload) => {
    if (command === "session:rename") {
      items[0] = { ...initial, title: (payload as Commands["session:rename"][0]).title };
      return Promise.resolve(items[0]);
    }
    if (command === "chat:fork") {
      assert.deepEqual(payload, { projectId: project.id, sessionId: initial.id, entryId: branch.forkEntryId });
      items.unshift(branch);
      return Promise.resolve(branch);
    }
    if (command === "session:remove") {
      const { sessionId } = payload as Commands["session:remove"][0];
      assert.equal(sessionId, initial.id);
      if (blocked) return Promise.resolve({ blockingBranches: [branch] });
      items.splice(0, items.length);
      return Promise.resolve({ sessionIds: [initial.id, branch.id] });
    }
  });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-terminal-session-actions-"));
  const terminal = createTerminalController(api, { dataDir });
  const { actions, getState } = terminal;
  try {
    await terminal.start();
    await actions.openPanel("rename");
    actions.setPanelInput("  Renamed   session  ");
    await actions.submitSessionPanel();
    assert.equal(getState().session?.title, "Renamed session");
    await actions.fork(12);
    assert.equal(getState().session?.id, branch.id);
    actions.selectSession(initial.id);
    await actions.openPanel("remove");
    await actions.submitSessionPanel();
    assert.match(getState().panel?.error ?? "", /branches first.*Branch/);
    assert.equal(getState().session?.id, initial.id);
    blocked = false;
    await actions.submitSessionPanel();
    assert.equal(getState().session, undefined);
    assert.equal(getState().panel, undefined);
  } finally {
    await terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("terminal session details loads usage and compacts the bound session", async () => {
  const first = session("first");
  const second = session("second");
  const compaction = Promise.withResolvers<Commands["chat:compact"][1]>();
  const calls: Commands["chat:compact"][0][] = [];
  const usageRequests: string[] = [];
  const { api } = fixture([first, second], (command, payload) => {
    if (command === "session:usage") {
      const { sessionId } = payload as Commands["session:usage"][0];
      usageRequests.push(sessionId);
      return Promise.resolve([{ kind: "model", name: "provider/model", tokens: 10, estimatedUsd: 0.01 }]);
    }
    if (command === "chat:compact") {
      const input = payload as Commands["chat:compact"][0];
      calls.push(input);
      return input.sessionId === first.id ? compaction.promise : Promise.resolve("nothing");
    }
  });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-details-"));
  const terminal = createTerminalController(api, { dataDir, sessionId: first.id });
  try {
    await terminal.start();
    await terminal.actions.openPanel("details");
    const firstDetails = terminal.getState().panel?.details?.controller;
    assert.ok(firstDetails);
    assert.equal(firstDetails.getState().usage?.[0]?.tokens, 10);
    firstDetails.setInstructions("  Keep filenames.  ");
    const compacting = firstDetails.compact();
    await firstDetails.compact();
    assert.equal(firstDetails.getState().compacting, true);
    assert.deepEqual(calls, [{ projectId: project.id, sessionId: first.id, instructions: "Keep filenames." }]);

    terminal.actions.selectSession(second.id);
    assert.equal(terminal.getState().panel, undefined);
    compaction.resolve("compacted");
    await compacting;
    assert.equal(firstDetails.getState().outcome, undefined);
    assert.deepEqual(usageRequests, [first.id]);

    await terminal.actions.openPanel("details");
    const secondDetails = terminal.getState().panel?.details?.controller;
    assert.ok(secondDetails);
    await secondDetails.compact();
    assert.equal(secondDetails.getState().outcome, "nothing");
    assert.deepEqual(calls.at(-1), { projectId: project.id, sessionId: second.id, instructions: undefined });
    assert.deepEqual(usageRequests, [first.id, second.id, second.id]);
  } finally {
    compaction.resolve("cancelled");
    await terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("terminal queue editing preserves the regular draft and uses the Durable edit lease", async () => {
  const operations: unknown[] = [];
  const id = 17;
  const { api } = fixture([session("running")], (command, payload) => {
    if (command === "chat:task-cancel" || command === "chat:queue-update" || command === "chat:queue-edit-finish") {
      operations.push(payload);
      return Promise.resolve();
    }
    if (command === "chat:queue-edit-start") {
      const { token } = payload as Commands["chat:queue-edit-start"][0];
      return Promise.resolve({ token, text: "Original queued text", images: [] });
    }
  }, [model], { status: "running", messages: [], model,
    queued: [{ id, preview: "Original queued text", delivery: "follow-up" }], canSteerQueued: true });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-terminal-queue-actions-"));
  const terminal = createTerminalController(api, { dataDir });
  const { actions, getState } = terminal;
  try {
    await terminal.start();
    actions.setDraft("Keep my regular draft");
    await actions.editQueued(id);
    const edit = getState().draft.queueEdit;
    assert.equal(edit?.text, "Original queued text");
    assert.equal(getState().scope?.queueReady, edit?.token);
    actions.setDraft("Updated queued text");
    await actions.send();
    assert.equal(getState().draft.text, "Keep my regular draft");
    assert.equal(getState().draft.queueEdit, undefined);
    await actions.updateQueue(id, { action: "steer" });
    await actions.cancelTool(91);
    const selection = { projectId: project.id, sessionId: "running" };
    assert.deepEqual(operations, [
      { ...selection, id, token: edit?.token, text: "Updated queued text" },
      { ...selection, id, action: "steer" },
      { ...selection, taskId: 91 },
    ]);
  } finally {
    await terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("terminal drafts restore image references and guard unavailable images", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-terminal-attachments-"));
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
  const imagePath = join(directory, "screen shot.png");
  const image = { name: "screen shot.png", mimeType: "image/png", data: png };
  const images = new Map<string, Commands["draft:images-read"][1]>();
  let available = false;
  let lastImageKey: string | undefined;
  let sentImages: Commands["chat:send"][0]["images"];
  const { api, commands } = fixture([session("images")], (command, payload) => {
    if (command === "project:list") return Promise.resolve([{ ...project, directory }]);
    if (command === "draft:images-read") {
      const { key } = payload as Commands["draft:images-read"][0];
      return available ? Promise.resolve(images.get(key)) : Promise.reject(new Error("Unavailable snapshot"));
    }
    if (command === "draft:images-write") {
      const { key, images: attachments } = payload as Commands["draft:images-write"][0];
      if (attachments.length) images.set(key, attachments);
      else images.clear();
      return Promise.resolve();
    }
    if (command === "draft:write") {
      const { draft } = payload as Commands["draft:write"][0];
      if (lastImageKey && lastImageKey !== draft?.attachmentsKey) images.delete(lastImageKey);
      lastImageKey = draft?.attachmentsKey;
    }
    if (command === "chat:send") {
      sentImages = (payload as Commands["chat:send"][0]).images;
      return Promise.resolve();
    }
  }, [{ ...model, supportsImages: true }]);
  let terminal = createTerminalController(api, { dataDir: directory });
  try {
    await writeFile(imagePath, Buffer.from(png, "base64"));
    await terminal.start();
    await terminal.actions.openPanel("attachments");
    terminal.actions.setPanelInput("screen shot.png");
    await terminal.actions.attachImage();
    assert.deepEqual(terminal.getState().draft.attachments, [image]);
    assert.equal(terminal.getState().composer.canSend, true);
    const saved = await readFile(join(directory, "terminal-ui.json"), "utf8");
    assert.ok((await api.invoke("draft:list"))[0].draft.attachmentsKey);
    assert.doesNotMatch(saved, /attachmentsKey/);
    assert.equal(saved.includes(png), false);
    await terminal.dispose();

    terminal = createTerminalController(api, { dataDir: directory });
    await terminal.start();
    assert.equal(terminal.getState().draft.imagesUnavailable, true);
    terminal.actions.setDraft("Do not silently drop the images");
    await terminal.actions.send();
    assert.equal(commands.includes("chat:send"), false);
    available = true;
    await terminal.actions.restoreAttachments();
    assert.deepEqual(terminal.getState().draft.attachments, [image]);
    assert.equal(terminal.getState().composer.canSend, true);
    await terminal.actions.send();
    assert.deepEqual(sentImages, [{ mimeType: image.mimeType, data: png }]);
    assert.equal(images.size, 0);
    await terminal.actions.openPanel("attachments");
    terminal.actions.setPanelInput(imagePath);
    await terminal.actions.attachImage();
    terminal.actions.setDraft("Keep this text after removing the image");
    await terminal.actions.removeImage(0);
    assert.deepEqual(terminal.getState().draft.attachments, []);
    assert.equal(images.size, 0);
    assert.equal(terminal.getState().draft.text, "Keep this text after removing the image");
  } finally {
    await terminal.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("terminal sends wait for their persisted request and retry the same ID after a failed write", async () => {
  const firstWrite = Promise.withResolvers<void>();
  const retryWrite = Promise.withResolvers<void>();
  const requests: string[] = [];
  const submitted: string[] = [];
  const { api } = fixture([session("existing")], (command, payload) => {
    if (command === "draft:write") {
      const id = (payload as Commands["draft:write"][0]).draft?.pendingRequestId;
      if (id) {
        requests.push(id);
        return requests.length === 1 ? firstWrite.promise : retryWrite.promise;
      }
    }
    if (command === "chat:send") {
      submitted.push((payload as Commands["chat:send"][0]).requestId!);
      return Promise.resolve();
    }
  });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-terminal-draft-checkpoint-"));
  const terminal = createTerminalController(api, { dataDir });
  try {
    await terminal.start();
    terminal.actions.setDraft("Send this only after saving its request");
    const sending = terminal.actions.send();
    assert.equal(requests.length, 1);
    assert.deepEqual(submitted, []);
    firstWrite.reject(new Error("The draft store is unavailable."));
    await sending;
    assert.deepEqual(submitted, []);
    assert.match(terminal.getState().draft.error ?? "", /draft store is unavailable/);
    assert.equal(terminal.getState().draft.text, "Send this only after saving its request");
    const retry = terminal.actions.send();
    assert.deepEqual(requests, [requests[0], requests[0]]);
    assert.deepEqual(submitted, []);
    retryWrite.resolve();
    await retry;
    assert.deepEqual(submitted, [requests[0]]);
    assert.equal(terminal.getState().draft.text, "");
  } finally {
    firstWrite.resolve();
    retryWrite.resolve();
    await terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("closing the terminal drains an attachment through staging and canonical publication", async () => {
  const staging = Promise.withResolvers<void>();
  const stageStarted = Promise.withResolvers<void>();
  const saving = Promise.withResolvers<void>();
  const saveStarted = Promise.withResolvers<void>();
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-close-attachment-"));
  let key: string | undefined;
  const { api } = fixture([session("existing")], (command, payload) => {
    if (command === "project:list") return Promise.resolve([{ ...project, directory: dataDir }]);
    if (command === "draft:images-write") {
      key = (payload as Commands["draft:images-write"][0]).key;
      stageStarted.resolve();
      return staging.promise;
    }
    if (command === "draft:write" && (payload as Commands["draft:write"][0]).draft?.attachmentsKey) {
      assert.equal((payload as Commands["draft:write"][0]).draft?.attachmentsKey, key);
      saveStarted.resolve();
      return saving.promise;
    }
  }, [{ ...model, supportsImages: true }]);
  const terminal = createTerminalController(api, { dataDir });
  try {
    await writeFile(join(dataDir, "screen.png"), Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64"));
    await terminal.start();
    await terminal.actions.openPanel("attachments");
    terminal.actions.setPanelInput("screen.png");
    const attaching = terminal.actions.attachImage();
    await stageStarted.promise;
    let closed = false;
    const closing = terminal.dispose().then(() => { closed = true; });
    await Promise.resolve();
    assert.equal(closed, false);
    staging.resolve();
    await saveStarted.promise;
    assert.equal(closed, false);
    saving.resolve();
    await Promise.all([closing, attaching]);
    assert.equal(closed, true);
  } finally {
    staging.resolve();
    saving.resolve();
    await terminal.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("terminal remembers a project's manual thinking level for new sessions across reopen", async () => {
  const other: Project = { ...project, id: "other", name: "Other", directory: "/other" };
  const reasoning: ModelOption = { ...model, thinking: ["off", "low", "medium", "high"] };
  const fixed: ModelOption = { ...model, id: "fixed" };
  const { api } = fixture([session("current"), session("older")], (command, payload) => {
    if (command === "project:list") return Promise.resolve([project, other]);
    if (command === "session:list" && (payload as Commands["session:list"][0]).projectId === other.id) return Promise.resolve([]);
  }, [reasoning, fixed], { status: "idle", messages: [], model: reasoning, thinking: "low" });
  const dataDir = await mkdtemp(join(tmpdir(), "pideck-project-thinking-"));
  let terminal = createTerminalController(api, { dataDir, sessionId: "current" });
  try {
    await terminal.start();
    terminal.actions.selectThinking("high");
    assert.equal(terminal.getState().composer.thinking, "high");
    terminal.actions.selectSession("older");
    assert.equal(terminal.getState().composer.thinking, "low");

    terminal.actions.newSession();
    assert.equal(terminal.getState().composer.thinking, "high");
    assert.equal(terminal.getState().draft.thinking, undefined);
    terminal.actions.selectModel("provider/fixed");
    assert.equal(terminal.getState().composer.thinking, "off");
    terminal.actions.selectModel("provider/model");
    assert.equal(terminal.getState().composer.thinking, "high");

    await terminal.actions.selectProject(other.id);
    assert.equal(terminal.getState().composer.thinking, "medium");
    terminal.actions.selectThinking("low");
    await terminal.actions.selectProject(project.id);
    terminal.actions.newSession();
    assert.equal(terminal.getState().composer.thinking, "high");
    await terminal.dispose();

    terminal = createTerminalController(api, { dataDir });
    await terminal.start();
    terminal.actions.newSession();
    assert.equal(terminal.getState().composer.thinking, "high");
    assert.equal(terminal.getState().draft.thinking, undefined);
    await terminal.actions.selectProject(other.id);
    assert.equal(terminal.getState().preferences.projectThinking?.[other.id], "low");
  } finally {
    await terminal.dispose();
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
    await terminal.dispose();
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
    await terminal.dispose();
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
      finally { await terminal.dispose(); }
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
