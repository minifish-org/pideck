import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChatGap, DraftImage, Pideck, QueueUpdate, Thinking } from "../shared/api";
import { sessionTitle } from "../shared/session-title";
import type { RemovalPreview } from "../shared/transport";
import {
  acknowledgeDraft, beginQueueEdit, cancelRun, chooseDraftModel, claimQueueEdit, composerState, continueRun,
  editDraftText, finishQueueEdit, runPresentation, sendDraft,
} from "../ui/chat-actions";
import type { RunControlState, RunControlTracker } from "../ui/chat-actions";
import { modelKey, resolveModel } from "../ui/chat";
import { emptyConversation, readableError, watchConversation } from "../ui/conversation";
import { emptyDraft, retainQueueEditText } from "../ui/draft";
import type { Drafts } from "../ui/draft";
import { createDraftWriter, loadStoredDrafts } from "../ui/draft-store";
import { appendDraftImages, discardDraftImages, removeDraftImage, restoreDraftImages } from "../ui/draft-attachments";
import { createWorkspace, workspaceDefaults } from "../ui/workspace";
import { navigationPlacement, toggleWorkspaceNavigation, toggleWorkspaceTools, workspacePlacement, workspaceSidebarSize, workspaceToolsSize } from "../ui/WorkspaceView";
import type { ReviewSelection } from "../ui/Message";
import { createReview, type ReviewController } from "../ui/review";
import { loadPickerModels } from "../ui/ModelPickerView";
import { runQueueUpdate, type QueueUpdateState } from "../ui/QueuedMessagesView";
import { createSessionDetails, type SessionDetailsController } from "../ui/session-details";
import type { WorkspacePreferences } from "../ui/workspace";
import { readAttachment } from "./images";
import type { TerminalWorkspace } from "./workspace";

const idleControl = { stopping: false, continuing: false };
const noToolDisclosure: ReadonlyMap<string, boolean> = new Map();

type Options = { dataDir: string; projectId?: string; sessionId?: string; modelKey?: string };
type ControllerApi = Pideck & Partial<Pick<TerminalWorkspace, "addProject" | "planProjectRemoval" | "removeProject">>;
type PanelKind = "search" | "session" | "details" | "rename" | "remove" | "project-add" | "project-remove" | "models" | "queued" | "attachments";
type Panel = {
  kind: PanelKind; input: string; focusRequest: number; pending?: boolean; error?: string;
  details?: { controller: SessionDetailsController; unsubscribe: () => void };
  removal?: RemovalPreview & { projectId: string };
};
type Changes = {
  review: ReviewController; unsubscribe: () => void; projectId: string;
  focusRequest: number; toolDraft?: string;
  fileInput?: { value: string; focusRequest: number };
  file?: { href: string; path: string; text: string; line?: number };
  requestId?: string; error?: string;
};
type DraftScope = {
  control: RunControlTracker;
  state: RunControlState;
  error?: string;
  scrollToLatest?: number;
  toolDisclosure?: Map<string, boolean>;
  queueReady?: string;
  queueImages?: { mimeType: string; data: string }[];
  queueClaim?: string;
  queueSaving?: boolean;
  queueUpdate?: QueueUpdateState;
  forking?: boolean;
  imageRead?: Promise<void>;
};

function restore(path: string): { preferences: WorkspacePreferences; drafts: Drafts; legacy?: string } {
  let raw: string | undefined;
  try {
    raw = readFileSync(path, "utf8");
    const saved = JSON.parse(raw) as { preferences?: WorkspacePreferences; drafts?: Drafts };
    const preferences = saved.preferences;
    const drafts = Object.fromEntries(Object.entries(saved.drafts ?? {}).flatMap(([projectId, items]) => {
      if (!items || typeof items !== "object" || Array.isArray(items)) return [];
      return [[projectId, Object.fromEntries(Object.entries(items).flatMap(([id, draft]) => {
        if (typeof draft?.text !== "string") return [];
        const attachmentsKey = typeof draft.attachmentsKey === "string" ? draft.attachmentsKey : undefined;
        return [[id, { ...emptyDraft, text: draft.text, pendingRequestId: draft.pendingRequestId,
          model: draft.model, thinking: draft.thinking, queueEdit: draft.queueEdit,
          attachmentsKey, imagesUnavailable: attachmentsKey ? true as const : undefined }]];
      }))]];
    }));
    return { preferences: { ...workspaceDefaults(), ...preferences }, drafts, legacy: saved.drafts && raw };
  } catch {
    return { preferences: workspaceDefaults(), drafts: {}, legacy: raw };
  }
}

export function createTerminalController(api: ControllerApi, options: Options) {
  const path = join(options.dataDir, "terminal-ui.json");
  const initial = restore(path);
  const workspace = createWorkspace(api, {
    preferences: { ...initial.preferences, projectId: options.projectId ?? initial.preferences.projectId,
      model: options.modelKey ?? initial.preferences.model },
  });
  const draftWriter = createDraftWriter(api);
  const listeners = new Set<() => void>();
  const scopes = new Map<string, DraftScope>();
  let watch: ReturnType<typeof watchConversation> | undefined;
  let conversation = emptyConversation;
  let watchKey: string | undefined;
  let savedPreferences = initial.preferences;
  let legacyBackedUp = !initial.legacy;
  let savedDrafts: Drafts = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing = false;
  let composerTarget: string | undefined;
  let focusRequest = 0;
  let composerFocus = 0;
  let navigationFocus: number | undefined;
  let changesFocus: number | undefined;
  let viewportColumns = 112;
  let drawerRequested = false;
  let scrollRequest = 0;
  let panel: Panel | undefined;
  let changes: Changes | undefined;
  let notice: string | undefined;
  let disposed = false;
  const expanded = new Map<string, boolean>();

  function notify() {
    for (const listener of listeners) listener();
  }

  function requestComposerFocus() {
    composerFocus = ++focusRequest;
    notify();
  }

  function navigationIntent() {
    return { wide: viewportColumns >= 84, preferred: workspace.getState().preferences.navigation, requested: drawerRequested };
  }

  function changesPlacement() {
    const sidebarColumns = navigationPlacement(navigationIntent()) === "docked" ? workspaceSidebarSize : 0;
    return workspacePlacement(Boolean(changes), viewportColumns - sidebarColumns - workspaceToolsSize >= 60);
  }

  function toggleNavigation() {
    const intent = navigationIntent();
    const next = toggleWorkspaceNavigation(intent);
    drawerRequested = next.requested;
    if (next.preferred !== intent.preferred) {
      workspace.actions.setPreferences(current => ({ ...current, navigation: next.preferred }));
    } else if (intent.requested && !drawerRequested) closeDrawerFocus();
    else notify();
  }

  function closeDrawerFocus() {
    navigationFocus = ++focusRequest;
    notify();
  }

  function closeNavigation() {
    if (!drawerRequested) return false;
    drawerRequested = false;
    closeDrawerFocus();
    return true;
  }

  function acceptedSend(projectId: string, draftId: string) {
    const active = getState();
    if (active.project?.id !== projectId || active.draftId !== draftId || !active.scope) return;
    active.scope.scrollToLatest = ++scrollRequest;
    requestComposerFocus();
  }

  function save() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const { preferences } = workspace.getState();
    if (savedPreferences === preferences) return;
    try {
      if (!legacyBackedUp && initial.legacy) {
        const backup = path + ".legacy-drafts";
        const archived = existsSync(backup);
        if (!archived || readFileSync(backup, "utf8") !== initial.legacy) {
          const archive = archived ? `${backup}.${crypto.randomUUID()}` : backup;
          writeFileSync(archive + ".new", initial.legacy, { mode: 0o600 });
          renameSync(archive + ".new", archive);
        }
        legacyBackedUp = true;
      }
      writeFileSync(path + ".new", JSON.stringify({ preferences }), { mode: 0o600 });
      renameSync(path + ".new", path);
      savedPreferences = preferences;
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
      defaultModel: preferences.model, savedConnectionsPending,
      readProjectThinking: project && (() => preferences.projectThinking?.[project.id]),
      queueSaving: scope?.queueSaving, queueReady: scope?.queueReady, ...runState,
    });
    const waitingForModel = Boolean(options.modelKey && draft.model === options.modelKey && composer.busy
      && composer.activeKey !== options.modelKey);
    const pendingSessions = Boolean(project && !state.sessions && !state.sessionErrors[project.id]);
    const loading = !state.projects || pendingSessions
      || Boolean(session && !conversation.connected && !conversation.error);
    return {
      ...state, api, conversation, selection, scope, composer: waitingForModel ? { ...composer, canSend: false } : composer,
      focusComposer: project && !pendingSessions ? composerFocus : undefined,
      navigationFocus, changesFocus,
      navigationMode: project ? navigationPlacement(navigationIntent()) : "hidden" as const,
      changesMode: changesPlacement(),
      scrollToLatest: scope?.scrollToLatest,
      toolDisclosure: scope?.toolDisclosure ?? noToolDisclosure,
      canRemoveProject: Boolean(project && api.planProjectRemoval && api.removeProject),
      panel, notice, expanded, changes, reviewState: changes?.review.getState(),
      error: scope?.error ?? scope?.queueUpdate?.error ?? draft.error ?? (waitingForModel ? "Wait for the current run to finish before sending with the requested model." : undefined)
        ?? (project && state.sessionErrors[project.id]) ?? state.projectsError ?? state.modelsError,
      loading,
      run: runPresentation(conversation.view, runState, connected, draft.sending, scope?.queueSaving),
    };
  }

  const unsubscribe = workspace.subscribe(() => {
    const { project, session, draftId, preferences, drafts } = workspace.getState();
    if (writing && drafts !== savedDrafts) {
      const previous = savedDrafts;
      savedDrafts = drafts;
      draftWriter.save(previous, drafts, (projectId, id, error) => {
        workspace.actions.updateDraft(projectId, id, value => value === emptyDraft || value.error
          ? value : { ...value, error: readableError(error) });
      });
    }
    if (disposed) return;
    const target = project && `${project.id}/${draftId}`;
    const changedTarget = target !== composerTarget;
    if (changedTarget) {
      composerTarget = target;
      composerFocus = ++focusRequest;
      clearPanel();
      if (changes && changes.projectId !== project?.id) clearChanges();
      if (changes?.toolDraft && changes.toolDraft !== draftId) {
        changes.toolDraft = undefined;
        closeReviewFile();
        changes.review.setSelection({});
      }
    }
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
          workspace.actions.updateDraft(session.projectId, session.id, draft => {
            const acknowledged = acknowledgeDraft(draft, draft, next.view);
            if (!acknowledged.queueEdit || state.scope?.queueSaving || !next.connected || !next.view
              || next.view.queued?.some(item => item.id === acknowledged.queueEdit?.id)) return acknowledged;
            return retainQueueEditText(acknowledged);
          });
          if (!next.connected && state.scope) {
            state.scope.queueClaim = undefined;
            state.scope.queueReady = undefined;
            state.scope.queueImages = undefined;
          }
          void claimActiveQueueEdit();
          notify();
        });
      }
    }
    if (writing && savedPreferences !== preferences) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, 80);
      timer.unref();
    }
    if (changedTarget) void restoreAttachments();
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

  function restoreAttachments() {
    const current = target();
    const key = current?.draft.attachmentsKey;
    if (!current || !key || !current.draft.imagesUnavailable) return;
    const { scope } = current;
    if (scope.imageRead) return scope.imageRead;
    const ref = { projectId: current.project.id, draftId: current.draftId, key };
    scope.imageRead = restoreDraftImages(current.updateDraft, () => api.invoke("draft:images-read", ref))
      .then(() => {}).finally(() => { scope.imageRead = undefined; });
    return scope.imageRead;
  }

  function attachmentTarget(current: NonNullable<ReturnType<typeof target>>) {
    const { project, draftId, updateDraft } = current;
    return {
      updateDraft,
      async persist(images: DraftImage[]) {
        if (!images.length) return;
        const key = crypto.randomUUID();
        await api.invoke("draft:images-write", { projectId: project.id, draftId, key, images });
        return key;
      },
    };
  }

  function claimActiveQueueEdit() {
    const current = target();
    const edit = current?.draft.queueEdit;
    const watchId = current?.conversation.watchId;
    if (!current?.selection || !current.conversation.connected || !edit || !watchId || current.scope.queueSaving) return;
    const { scope } = current;
    const claim = `${watchId}/${edit.token}`;
    if (scope.queueClaim === claim) return;
    scope.queueClaim = claim;
    scope.queueReady = undefined;
    scope.queueImages = undefined;
    const selection = current.selection;
    const isActive = () => !disposed && scope.queueClaim === claim;
    return draftWriter.flush(selection.projectId, selection.sessionId).then(() => {
      if (!isActive()) return;
      return claimQueueEdit({
        api, selection, edit, updateDraft: current.updateDraft, isActive,
        onAcquired({ token, images }) {
          scope.queueReady = token;
          scope.queueImages = images;
          scope.queueClaim = `${watchId}/${token}`;
        },
      });
    }).catch(error => {
      if (isActive()) current.updateDraft(draft => draft.queueEdit?.token === edit.token
        ? { ...draft, error: readableError(error) } : draft);
    });
  }

  function clearPanel() {
    panel?.details?.unsubscribe();
    panel?.details?.controller.close();
    panel = undefined;
  }

  function closePanel() {
    if (!panel || panel.kind === "project-remove" && panel.pending && panel.removal) return false;
    clearPanel();
    requestComposerFocus();
    return true;
  }

  function revealConversation() {
    drawerRequested = false;
    clearPanel();
    if (changesPlacement() === "overlay") clearChanges();
  }

  function selectSessionFrom(projectId: string, id: string) {
    revealConversation();
    expanded.set(projectId, true);
    const { session, project } = workspace.getState();
    if (session?.id === id && project?.id === projectId) requestComposerFocus();
    workspace.actions.selectSession(projectId, id);
    workspace.actions.selectProject(projectId);
  }

  async function openPanel(kind: PanelKind) {
    const state = getState();
    if (kind === "rename" && !state.session) return;
    if (kind === "details" && !state.selection) return;
    if (kind === "project-add" && !api.addProject) return;
    if (kind === "project-remove" && !state.canRemoveProject) return;
    if (kind === "models" && !state.composer.canChooseModel) return;
    drawerRequested = false;
    clearPanel();
    panel = { kind, input: kind === "rename" && state.session ? state.session.title : "", focusRequest: ++focusRequest };
    const details = kind === "details" && state.selection ? createSessionDetails(api, state.selection) : undefined;
    if (details) panel.details = { controller: details, unsubscribe: details.subscribe(notify) };
    notice = undefined;
    notify();
    if (details) return details.open();
    if (kind === "search") void workspace.actions.refreshSessions(state.projects?.map(project => project.id));
    if (kind === "project-remove" && state.project) return planProjectRemoval(panel, state.project.id);
    if (kind === "models" && state.savedConnectionsPending) return loadModels();
  }

  function toggleChanges() {
    if (toggleWorkspaceTools(Boolean(changes), () => { drawerRequested = false; })) openChanges();
    else closeChanges();
  }

  async function submitProject() {
    const active = panel;
    if (active?.kind !== "project-add" || active.pending || !active.input.trim() || !api.addProject) return;
    const { input } = active;
    const directory = input === "~" || input.startsWith("~/") ? join(homedir(), input.slice(2)) : input;
    active.pending = true;
    active.error = undefined;
    notify();
    try {
      const project = await api.addProject(directory);
      if (disposed) return;
      const shouldOpen = panel === active;
      workspace.actions.recordProject(project);
      if (shouldOpen) await actions.selectProject(project.id);
    } catch (error) {
      active.error = readableError(error);
    } finally {
      active.pending = false;
      if (panel === active) notify();
    }
  }

  async function planProjectRemoval(active: Panel, projectId: string) {
    if (!api.planProjectRemoval) return;
    active.pending = true;
    notify();
    try {
      active.removal = { ...await api.planProjectRemoval(projectId), projectId };
    } catch (error) {
      active.error = readableError(error);
    } finally {
      active.pending = false;
      if (panel === active) notify();
    }
  }

  async function submitProjectRemoval() {
    const active = panel;
    const plan = active?.removal;
    if (active?.kind !== "project-remove" || active.pending || !plan || !api.removeProject
      || workspace.getState().project?.id !== plan.projectId) return;
    const { projectId, scope } = plan;
    active.pending = true;
    active.error = undefined;
    notify();
    try {
      const result = await api.removeProject(projectId, scope);
      expanded.delete(projectId);
      for (const key of scopes.keys()) {
        if (key.startsWith(`${projectId}/`)) scopes.delete(key);
      }
      notice = result.warning;
      workspace.actions.forgetRemoval(projectId, undefined, result.sessionIds);
      if (panel === active) closePanel();
      await workspace.actions.refreshSessions();
    } catch (error) {
      active.removal = undefined;
      active.error = readableError(error);
    } finally {
      active.pending = false;
      notify();
    }
  }

  function loadModels() {
    const current = panel;
    if (current?.kind !== "models") return;
    return loadPickerModels(current, workspace.actions.loadSavedModels, () => { if (panel === current) notify(); });
  }

  function clearChanges() {
    cancelReviewFile();
    changes?.unsubscribe();
    changes?.review.close();
    changes = undefined;
  }

  function closeChanges() {
    if (!changes) return false;
    clearChanges();
    changesFocus = ++focusRequest;
    notify();
    return true;
  }

  function openChanges(selection?: ReviewSelection) {
    const { project, preferences, draftId } = workspace.getState();
    if (!project) return;
    clearChanges();
    const review = createReview(api, project, {
      selection, rememberedPath: preferences.reviewPaths[project.id],
      rememberPath(path) {
        workspace.actions.setPreferences(current => {
          if (current.reviewPaths[project.id] === path) return current;
          const reviewPaths = { ...current.reviewPaths };
          if (path) reviewPaths[project.id] = path;
          else delete reviewPaths[project.id];
          return { ...current, reviewPaths };
        });
      },
    });
    changes = { projectId: project.id, review, unsubscribe: review.subscribe(notify), focusRequest: ++focusRequest,
      toolDraft: selection ? draftId : undefined };
    review.open();
  }

  function cancelReviewFile() {
    if (!changes?.requestId) return;
    const { projectId, requestId } = changes;
    changes.requestId = undefined;
    void api.invoke("review:file-cancel", { projectId, requestId }).catch(() => {});
  }

  function showReviewFileInput() {
    if (!changes) return;
    changes.fileInput = { value: "", focusRequest: ++focusRequest };
    changes.error = undefined;
    notify();
  }

  function closeReviewFile() {
    if (!changes) return;
    cancelReviewFile();
    changes.file = undefined;
    changes.fileInput = undefined;
    changes.error = undefined;
    notify();
  }

  async function openReviewFile(href = changes?.fileInput?.value) {
    const current = changes;
    href = href?.trim();
    if (!current || !href) return;
    cancelReviewFile();
    const { projectId } = current;
    const requestId = current.requestId = crypto.randomUUID();
    current.error = undefined;
    notify();
    try {
      const target = await api.invoke("review:resolve-link", { projectId, href });
      if (changes !== current || current.requestId !== requestId) return;
      const { path, contents, reason } = await api.invoke("review:file", { projectId, path: target.path, requestId });
      if (changes !== current || current.requestId !== requestId) return;
      const text = contents?.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "\uFFFD");
      current.file = { href, path, line: target.line, text: text || reason || "Empty file." };
      current.fileInput = undefined;
    } catch (error) {
      if (changes === current && current.requestId === requestId) current.error = readableError(error);
    } finally {
      if (changes === current && current.requestId === requestId) {
        current.requestId = undefined;
        notify();
      }
    }
  }

  function reviewTool(review: ReviewSelection) {
    openChanges(review);
  }

  async function submitSessionPanel() {
    const current = target();
    const active = panel;
    if (!current?.selection || !active || active.pending || (active.kind !== "rename" && active.kind !== "remove")) return;
    const { selection } = current;
    const title = sessionTitle(active.input);
    if (active.kind === "rename" && !title) return;
    active.pending = true;
    active.error = undefined;
    notify();
    try {
      if (active.kind === "rename") {
        await workspace.actions.renameSession(selection, title);
      } else {
        const result = await api.invoke("session:remove", selection);
        if (result && "blockingBranches" in result) {
          throw new Error(`Remove this session’s branches first: ${result.blockingBranches.map(branch => branch.title).join(", ")}`);
        }
        if (result) {
          workspace.actions.forgetRemoval(selection.projectId, selection.sessionId, result.sessionIds);
          scopes.delete(`${selection.projectId}/${selection.sessionId}`);
          notice = result.warning;
        }
      }
      if (panel === active) closePanel();
      void workspace.actions.refreshSessions([selection.projectId]);
    } catch (error) {
      active.error = readableError(error);
      notify();
    } finally {
      active.pending = false;
      notify();
    }
  }

  async function finishActiveQueueEdit(save: boolean) {
    const current = target();
    if (!current) return;
    const { scope } = current;
    await finishQueueEdit({
      api, selection: current.selection, edit: current.draft.queueEdit, save, canSave: current.composer.canSaveQueue,
      ready: scope.queueReady, saving: Boolean(scope.queueSaving), updateDraft: current.updateDraft,
      setSaving(saving) {
        scope.queueSaving = saving;
        notify();
      },
      onSettled() {
        if (getState().scope === scope) requestComposerFocus();
      },
    });
  }

  function applyModelChoice(key: string) {
    const current = target();
    if (!current || !resolveModel(current.models, key)?.configured) return;
    current.updateDraft(draft => chooseDraftModel(draft, key, current.composer.model && modelKey(current.composer.model)));
    workspace.actions.setPreferences(preferences => ({ ...preferences, model: key }));
  }

  const actions = {
    setViewport(columns: number) {
      viewportColumns = columns;
      if (navigationIntent().wide) drawerRequested = false;
    },
    toggleNavigation, closeNavigation, toggleChanges, closeChanges,
    closeChangesOnEscape() { return !drawerRequested && !panel && closeChanges(); },
    async selectProject(id: string) {
      revealConversation();
      expanded.set(id, true);
      if (workspace.getState().project?.id === id) requestComposerFocus();
      workspace.actions.selectProject(id);
      await workspace.actions.refreshSessions([id]);
    },
    selectSession(id: string) {
      const { project } = workspace.getState();
      if (project) selectSessionFrom(project.id, id);
    },
    selectSessionFrom,
    async toggleProject(id: string, isExpanded: boolean) {
      const state = workspace.getState();
      expanded.set(id, isExpanded);
      notify();
      if (isExpanded && !state.sessionLists[id]) await workspace.actions.refreshSessions([id]);
    },
    refreshProjects: workspace.actions.refreshProjects,
    refreshSessions(id: string) { return workspace.actions.refreshSessions([id]); },
    newSession(id = workspace.getState().project?.id) {
      const { project, session, sessionLists } = workspace.getState();
      if (!id || !sessionLists[id]) return;
      revealConversation();
      expanded.set(id, true);
      if (project?.id === id && !session) requestComposerFocus();
      workspace.actions.openDraft(id);
    },
    openPanel, closePanel, submitProject, submitSessionPanel, submitProjectRemoval, reviewTool,
    showReviewFileInput, closeReviewFile, openReviewFile,
    setReviewFileInput(value: string) {
      if (!changes?.fileInput) return;
      changes.fileInput.value = value.slice(0, 16_384);
      notify();
    },
    refreshChanges() {
      changes?.review.refresh();
      if (changes?.file) void openReviewFile(changes.file.href);
    },
    selectReviewFile(path: string) {
      closeReviewFile();
      changes?.review.selectFile(path);
    },
    setPanelInput(value: string) {
      if (!panel || panel.pending) return;
      const isPath = panel.kind === "attachments" || panel.kind === "project-add";
      panel.input = value.slice(0, isPath ? 4096 : 200);
      notify();
    },
    async attachImage() {
      const current = target();
      const activePanel = panel;
      const input = activePanel?.kind === "attachments" && activePanel.input.trim();
      if (!current?.composer.canAttach || !current.composer.model?.supportsImages || !input || current.draft.imagesUnavailable) return;
      if (await draftWriter.trackAttachment(appendDraftImages(attachmentTarget(current), [
        { read: remaining => readAttachment(input, current.project.directory, remaining) },
      ]))) {
        if (panel === activePanel && activePanel) activePanel.input = "";
        notify();
        await draftWriter.flush().catch(() => {});
      }
    },
    async removeImage(index: number) {
      const current = target();
      if (!current?.draft.attachments[index]) return;
      if (await draftWriter.trackAttachment(removeDraftImage(attachmentTarget(current), index))) {
        await draftWriter.flush().catch(() => {});
      }
    },
    async discardUnavailableImages() {
      const current = target();
      if (current?.draft.imagesUnavailable && await draftWriter.trackAttachment(discardDraftImages(attachmentTarget(current)))) {
        await draftWriter.flush().catch(() => {});
      }
    },
    restoreAttachments,
    loadModels,
    selectModel(key: string) {
      if (getState().composer.canChooseModel) applyModelChoice(key);
    },
    selectThinking(thinking: Thinking) {
      const current = target();
      if (!current?.composer.canChooseModel || !current.composer.model?.thinking.includes(thinking)) return;
      current.updateDraft(draft => ({ ...draft, thinking, error: undefined }));
      workspace.actions.setPreferences(preferences => ({
        ...preferences, projectThinking: { ...preferences.projectThinking, [current.project.id]: thinking },
      }));
    },
    setDraft(value: string) {
      target()?.updateDraft(draft => editDraftText(draft, value, draft.queueEdit?.id));
    },
    async send() {
      const current = target();
      if (!current || current.loading) return;
      if (current.draft.queueEdit) return finishActiveQueueEdit(true);
      await sendDraft({
        api, projectId: current.project.id, selection: current.selection, draft: current.draft,
        composer: current.composer, updateDraft: current.updateDraft,
        loadSavedModels: workspace.actions.loadSavedModels,
        onPending: async () => {
          await draftWriter.flush(current.project.id, current.draftId);
          if (disposed) throw new Error("The terminal workspace closed before sending.");
        },
        onSent: () => {
          acceptedSend(current.project.id, current.draftId);
          void workspace.actions.refreshSessions([current.project.id]);
        },
        onStarted: session => {
          workspace.actions.attachStartedSession(session);
          acceptedSend(session.projectId, session.id);
          void workspace.actions.refreshSessions([session.projectId]);
        },
      });
    },
    async editQueued(id: number) {
      const current = target();
      if (!current?.selection || !current.composer.canManageQueue || current.draft.queueEdit
        || !current.conversation.view?.queued?.some(item => item.id === id)) return;
      closePanel();
      current.updateDraft(draft => beginQueueEdit(draft, id));
      try { await draftWriter.flush(); }
      catch { return; }
      if (getState().scope !== current.scope) return;
      requestComposerFocus();
      return claimActiveQueueEdit();
    },
    cancelQueueEdit() {
      return finishActiveQueueEdit(false);
    },
    retryQueueEdit() {
      const scope = getState().scope;
      if (!scope || scope.queueReady) return;
      scope.queueClaim = undefined;
      return claimActiveQueueEdit();
    },
    async updateQueue(id: number, change: QueueUpdate) {
      const current = target();
      if (!current?.selection || !current.composer.canManageQueue || current.draft.queueEdit
        || current.scope.queueUpdate?.pending || !current.conversation.view?.queued?.some(item => item.id === id)) return;
      const queue = current.scope.queueUpdate ??= {};
      current.scope.error = undefined;
      await runQueueUpdate(queue, api, current.selection, id, change, notify);
    },
    dismissQueueError() {
      const queue = getState().scope?.queueUpdate;
      if (queue?.error) {
        queue.error = undefined;
        notify();
      }
    },
    async fork(entryId: number) {
      const current = target();
      if (!current?.selection || !current.conversation.connected || current.scope.forking) return;
      current.scope.forking = true;
      current.scope.error = undefined;
      notify();
      try {
        const forked = await workspace.actions.forkSession(current.selection, entryId);
        if (!forked) return;
        if (getState().scope === current.scope) selectSessionFrom(forked.projectId, forked.id);
        void workspace.actions.refreshSessions([forked.projectId]);
      } catch (error) { current.scope.error = readableError(error); }
      finally {
        current.scope.forking = false;
        notify();
      }
    },
    async cancelTool(taskId: number) {
      const current = target();
      if (!current?.selection || !current.composer.canCancelTool) return;
      try { await api.invoke("chat:task-cancel", { ...current.selection, taskId }); }
      catch (error) {
        current.scope.error = readableError(error);
        notify();
      }
    },
    setToolExpanded(id: string, expanded: boolean) {
      const scope = getState().scope;
      if (!scope || scope.toolDisclosure?.get(id) === expanded) return;
      (scope.toolDisclosure ??= new Map()).set(id, expanded);
      notify();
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
      savedDrafts = await loadStoredDrafts(api, "terminal", initial.drafts);
      workspace.actions.restoreDrafts(savedDrafts);
      writing = true;
      await Promise.all([workspace.actions.refreshProjects(), workspace.actions.refreshModels()]);
      const { project } = workspace.getState();
      if (project) {
        if (options.sessionId) workspace.actions.selectSession(project.id, options.sessionId);
        await workspace.actions.refreshSessions([project.id]);
      }
      if (options.sessionId && !workspace.getState().sessions?.some(session => session.id === options.sessionId)) {
        throw new Error("Session not found in this project.");
      }
      if (options.modelKey) {
        const state = workspace.getState();
        const models = state.savedConnectionsPending && !resolveModel(state.models, options.modelKey)?.configured
          ? await workspace.actions.loadSavedModels() : state.models;
        if (!resolveModel(models, options.modelKey)?.configured) throw new Error(`Model ${options.modelKey} is not configured.`);
        applyModelChoice(options.modelKey);
      }
      await restoreAttachments();
      save();
      notify();
    },
    async dispose() {
      disposed = true;
      watch?.dispose();
      clearPanel();
      clearChanges();
      listeners.clear();
      try { await draftWriter.drain(); }
      finally {
        unsubscribe();
        if (writing) save();
      }
    },
  };
}

export type TerminalController = ReturnType<typeof createTerminalController>;
