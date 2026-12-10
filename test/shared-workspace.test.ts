import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatView, Command, Commands, HostEvent, ModelOption, Pideck, Project, Session, StoredDraftItem } from "../src/shared/api";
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

test("opening a workspace draft persists a session only after the first message", async () => {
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
