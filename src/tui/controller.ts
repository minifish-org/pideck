import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatGap, Pideck } from "../shared/api";
import { acknowledgeDraft, cancelRun, chooseDraftModel, composerState, continueRun, editDraftText, runPresentation, sendDraft } from "../ui/chat-actions";
import type { RunControlState, RunControlTracker } from "../ui/chat-actions";
import { modelKey, resolveModel } from "../ui/chat";
import { emptyConversation, readableError, watchConversation } from "../ui/conversation";
import { draftRequestId, emptyDraft, maxDraftLength } from "../ui/draft";
import type { Drafts } from "../ui/draft";
import { createWorkspace, workspaceDefaults } from "../ui/workspace";
import type { WorkspacePreferences } from "../ui/workspace";

const idleControl = { stopping: false, continuing: false };

type Options = { dataDir: string; projectId?: string; sessionId?: string; modelKey?: string };

function restore(path: string): { preferences: WorkspacePreferences; drafts: Drafts } {
  try {
    const saved = JSON.parse(readFileSync(path, "utf8")) as { preferences?: WorkspacePreferences; drafts?: Drafts };
    const preferences = saved.preferences;
    const drafts = Object.fromEntries(Object.entries(saved.drafts ?? {}).map(([projectId, items]) => [
      projectId, Object.fromEntries(Object.entries(items).flatMap(([id, draft]) =>
        typeof draft?.text === "string" ? [[id, { ...emptyDraft, text: draft.text, pendingRequestId: draft.pendingRequestId,
          model: draft.model, thinking: draft.thinking, queueEdit: draft.queueEdit }]] : [])),
    ]));
    return { preferences: { ...workspaceDefaults(), ...preferences }, drafts };
  } catch {
    return { preferences: workspaceDefaults(), drafts: {} };
  }
}

export function createTerminalController(api: Pideck, options: Options) {
  const path = join(options.dataDir, "terminal-ui.json");
  const initial = restore(path);
  const workspace = createWorkspace(api, {
    ...initial, preferences: { ...initial.preferences, projectId: options.projectId ?? initial.preferences.projectId,
      model: options.modelKey ?? initial.preferences.model },
  });
  const listeners = new Set<() => void>();
  const scopes = new Map<string, { control: RunControlTracker; state: RunControlState; error?: string }>();
  let watch: ReturnType<typeof watchConversation> | undefined;
  let conversation = emptyConversation;
  let watchKey: string | undefined;
  let lastSaved = initial;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing = false;

  function notify() {
    for (const listener of listeners) listener();
  }

  function save() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const { drafts, preferences } = workspace.getState();
    if (lastSaved.drafts === drafts && lastSaved.preferences === preferences) return;
    try {
      const savedDrafts = Object.fromEntries(Object.entries(drafts).map(([project, items]) => [
        project, Object.fromEntries(Object.entries(items).flatMap(([id, draft]) => {
          const { text, model, thinking, queueEdit } = draft;
          if (!text && !model && !thinking && !queueEdit) return [];
          return [[id, { text, model, thinking, queueEdit, pendingRequestId: draftRequestId(draft) }]];
        })),
      ]));
      writeFileSync(path + ".new", JSON.stringify({ preferences, drafts: savedDrafts }), { mode: 0o600 });
      renameSync(path + ".new", path);
      lastSaved = { drafts, preferences };
    } catch {
      // As with desktop storage, the active workspace remains usable.
    }
  }

  function getState() {
    const state = workspace.getState();
    const { project, session, draftId, draft, models, preferences, savedConnectionsPending } = state;
    const selection = session && { projectId: session.projectId, sessionId: session.id };
    const draftKey = project && `${project.id}/${draftId}`;
    let scope = draftKey ? scopes.get(draftKey) : undefined;
    if (draftKey && !scope) {
      scope = { control: {}, state: idleControl };
      scopes.set(draftKey, scope);
    }
    const connected = !session || conversation.connected;
    const runState = scope?.state ?? idleControl;
    const composer = composerState({
      draft, view: conversation.view, models, selection, connected,
      defaultModel: preferences.model, savedConnectionsPending, ...runState,
    });
    const waitingForModel = Boolean(options.modelKey && draft.model === options.modelKey && composer.busy
      && composer.activeKey !== options.modelKey);
    return {
      ...state, api, conversation, selection, scope, composer: waitingForModel ? { ...composer, canSend: false } : composer,
      error: scope?.error ?? draft.error ?? (waitingForModel ? "Wait for the current run to finish before sending with the requested model." : undefined)
        ?? (project && state.sessionErrors[project.id]) ?? state.projectsError ?? state.modelsError,
      loading: !state.projects || Boolean(project && !state.sessions && !state.sessionErrors[project.id])
        || Boolean(session && !conversation.connected && !conversation.error),
      run: runPresentation(conversation.view, runState, connected, draft.sending),
    };
  }

  const unsubscribe = workspace.subscribe(() => {
    const { session, preferences, drafts } = workspace.getState();
    const key = session && `${session.projectId}/${session.id}`;
    if (key !== watchKey) {
      watch?.dispose();
      watch = undefined;
      watchKey = key;
      conversation = emptyConversation;
      if (session) {
        const selection = { projectId: session.projectId, sessionId: session.id };
        watch = watchConversation(api, selection, () => workspace.getState().preferences.reading[session.projectId]?.[session.id]?.entryId, next => {
          const previous = conversation.view;
          conversation = next;
          const state = getState();
          if (state.scope && previous !== next.view) {
            const { control } = state.scope;
            state.scope.state = {
              ...state.scope.state, error: undefined,
              ...(!next.connected || (!state.composer.busy && !state.composer.agentCompacting)) && control.pending !== "cancel" ? { stopping: false } : {},
              ...(state.composer.busy || !next.view?.canContinue || next.view.runOutcome?.taskId !== control.request?.failureTaskId)
                ? { continuing: false } : {},
            };
          }
          workspace.actions.updateDraft(session.projectId, session.id, draft => acknowledgeDraft(draft, draft, next.view));
          notify();
        });
      }
    }
    if (writing && (lastSaved.preferences !== preferences || lastSaved.drafts !== drafts)) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, 80);
      timer.unref();
    }
    notify();
  });

  function target() {
    const state = getState();
    const { project, draftId, scope } = state;
    if (!project || !scope) return;
    return {
      ...state, project, scope,
      updateDraft: (change: Parameters<typeof workspace.actions.updateDraft>[2]) =>
        workspace.actions.updateDraft(project.id, draftId, change),
      updateRun: (patch: Partial<RunControlState>) => {
        scope.state = { ...scope.state, ...patch };
        notify();
      },
    };
  }

  const actions = {
    async selectProject(id: string) {
      workspace.actions.selectProject(id);
      await workspace.actions.refreshSessions([id]);
    },
    selectSession(id: string) {
      const { project } = workspace.getState();
      if (!project) return;
      workspace.actions.selectSession(project.id, id);
    },
    newSession() {
      const { project, sessions } = workspace.getState();
      if (!project || !sessions) return;
      workspace.actions.openDraft(project.id);
    },
    selectModel(key: string) {
      const current = target();
      if (!current || !resolveModel(current.models, key)?.configured) return;
      current.updateDraft(draft => chooseDraftModel(draft, key, current.composer.model && modelKey(current.composer.model)));
      workspace.actions.setPreferences(preferences => ({ ...preferences, model: key }));
    },
    setDraft(value: string) {
      target()?.updateDraft(draft => editDraftText(draft, value.slice(0, maxDraftLength)));
    },
    async send() {
      const current = target();
      if (!current || current.loading) return;
      await sendDraft({
        api, projectId: current.project.id, selection: current.selection, draft: current.draft,
        composer: current.composer, updateDraft: current.updateDraft,
        loadSavedModels: workspace.actions.loadSavedModels,
        onSent: () => { void workspace.actions.refreshSessions([current.project.id]); },
        onStarted: session => {
          workspace.actions.attachStartedSession(session);
          void workspace.actions.refreshSessions([session.projectId]);
        },
      });
    },
    async stop() {
      const current = target();
      if (current) await cancelRun({ api, selection: current.selection, control: current.scope.control, update: current.updateRun });
    },
    async continue() {
      const current = target();
      if (!current) return;
      await continueRun({ api, selection: current.selection, view: current.conversation.view, composer: current.composer,
        loadSavedModels: workspace.actions.loadSavedModels, control: current.scope.control, update: current.updateRun });
    },
    loadEarlier(gap?: ChatGap) {
      const scope = getState().scope;
      return watch?.loadEarlier(gap).catch(error => {
        if (scope) scope.error = readableError(error);
        notify();
      });
    },
    reconnect() {
      return watch?.retry();
    },
  };

  return {
    getState, actions,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async start() {
      await Promise.all([workspace.actions.refreshProjects(), workspace.actions.refreshModels()]);
      const { project, models } = workspace.getState();
      if (project) {
        if (options.sessionId) workspace.actions.selectSession(project.id, options.sessionId);
        await workspace.actions.refreshSessions([project.id]);
      }
      if (options.sessionId && !workspace.getState().sessions?.some(session => session.id === options.sessionId)) {
        throw new Error("Session not found in this project.");
      }
      if (options.modelKey) {
        if (!resolveModel(models, options.modelKey)?.configured) throw new Error(`Model ${options.modelKey} is not configured.`);
        actions.selectModel(options.modelKey);
      }
      writing = true;
      save();
      notify();
    },
    dispose() {
      unsubscribe();
      watch?.dispose();
      listeners.clear();
      if (writing) save();
    },
  };
}

export type TerminalController = ReturnType<typeof createTerminalController>;
