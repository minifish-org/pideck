import type { ModelCatalog, Pideck, Project, Selection, Session, Thinking } from "../shared/api";
import { normalizeSessionTitle } from "../shared/session-title";
import { readableError } from "./conversation";
import { acceptStartedDraft, emptyDraft, newSessionDraft, retainKeys, without } from "./draft";
import type { Draft, Drafts } from "./draft";
import { activeItem } from "./navigation";

export type ReadingPosition = { messageId: string; entryId: number; offset: number };
export type WorkspacePreferences = {
  projectId?: string;
  sessions: Record<string, string>;
  model?: string;
  projectThinking?: Record<string, Thinking>;
  reading: Record<string, Record<string, ReadingPosition>>;
  navigation: boolean;
  navigationWidth?: number;
  reviewPaths: Record<string, string>;
};

type WorkspaceData = {
  projects?: Project[];
  sessionLists: Record<string, Session[]>;
  sessionErrors: Record<string, string>;
  projectsError?: string;
  models: ModelCatalog["models"];
  modelsReady: boolean;
  modelsError?: string;
  savedConnectionsPending: boolean;
  preferences: WorkspacePreferences;
  drafts: Drafts;
};

export function workspaceDefaults(): WorkspacePreferences {
  return { sessions: {}, reading: {}, navigation: true, reviewPaths: {} };
}

function withSelection(data: WorkspaceData) {
  const project = activeItem(data.projects, data.preferences.projectId);
  const sessions = project && data.sessionLists[project.id];
  const selected = project && data.preferences.sessions[project.id];
  const session = selected === newSessionDraft ? undefined : activeItem(sessions, selected);
  const draftId = session?.id ?? newSessionDraft;
  const draft = (project && data.drafts[project.id]?.[draftId]) ?? emptyDraft;
  return { ...data, project, sessions, session, draftId, draft };
}

export type WorkspaceState = ReturnType<typeof withSelection>;

export function createWorkspace(api: Pideck, {
  preferences = workspaceDefaults(), drafts: initialDrafts = {},
}: { preferences?: WorkspacePreferences; drafts?: Drafts } = {}) {
  const initialPreferences = preferences;
  let state = withSelection({
    preferences, drafts: initialDrafts, sessionLists: {}, sessionErrors: {},
    models: [], modelsReady: false, savedConnectionsPending: false,
  });
  const listeners = new Set<() => void>();
  const removed = { projects: new Set<string>(), sessions: new Set<string>() };
  const sessionRequests = new Map<string, number>();
  let sessionSequence = 0;
  let projectRequest = 0;
  let modelRequest = 0;

  function publish(change: Partial<WorkspaceData>) {
    if (Object.entries(change).every(([key, value]) => state[key as keyof WorkspaceData] === value)) return;
    state = withSelection({ ...state, ...change });
    for (const listener of listeners) listener();
  }

  function setPreferences(update: (current: WorkspacePreferences) => WorkspacePreferences) {
    publish({ preferences: update(state.preferences) });
  }

  function restoreDrafts(drafts: Drafts) {
    initialDrafts = drafts;
    publish({ drafts });
  }

  function selectProject(id: string) {
    if (removed.projects.has(id) || state.project?.id === id) return;
    const previous = state.project?.id;
    const draft = previous ? state.drafts[previous]?.[newSessionDraft] : undefined;
    setPreferences(current => ({
      ...current, projectId: id,
      sessions: previous && current.sessions[previous] === newSessionDraft
        && !draft?.text.trim() && !draft?.attachments.length && !draft?.sending
        ? without(current.sessions, previous) : current.sessions,
    }));
  }

  function selectSession(projectId: string, id: string) {
    if (removed.projects.has(projectId) || removed.sessions.has(id)) return;
    setPreferences(current => current.sessions[projectId] === id ? current
      : { ...current, sessions: { ...current.sessions, [projectId]: id } });
  }

  function openDraft(projectId: string) {
    if (!state.projects?.some(item => item.id === projectId) || removed.projects.has(projectId)) return;
    selectProject(projectId);
    selectSession(projectId, newSessionDraft);
  }

  function updateDraft(projectId: string, draftId: string, update: (draft: Draft) => Draft) {
    if (removed.projects.has(projectId) || removed.sessions.has(draftId)) return;
    const projectDrafts = state.drafts[projectId] ?? {};
    const before = projectDrafts[draftId] ?? emptyDraft;
    const after = update(before);
    if (after !== before) publish({ drafts: { ...state.drafts, [projectId]: { ...projectDrafts, [draftId]: after } } });
  }

  function rememberReading(projectId: string, sessionId: string, position?: ReadingPosition) {
    if (removed.projects.has(projectId) || removed.sessions.has(sessionId)) return;
    setPreferences(current => {
      const positions = current.reading[projectId] ?? {};
      const previous = positions[sessionId];
      if (previous?.messageId === position?.messageId && previous?.offset === position?.offset) return current;
      const next = position ? { ...positions, [sessionId]: position } : without(positions, sessionId);
      return { ...current, reading: Object.keys(next).length
        ? { ...current.reading, [projectId]: next } : without(current.reading, projectId) };
    });
  }

  function saveSelection() {
    const { project, session, preferences } = state;
    if (!project || (preferences.projectId === project.id && (!session || preferences.sessions[project.id] === session.id))) return;
    publish({ preferences: {
      ...preferences, projectId: project.id,
      sessions: session ? { ...preferences.sessions, [project.id]: session.id } : preferences.sessions,
    } });
  }

  async function refreshProjects() {
    const request = ++projectRequest;
    publish({ projectsError: undefined });
    try {
      const projects = await api.invoke("project:list");
      if (request !== projectRequest) return;
      const available = new Set(projects.map(({ id }) => id));
      const current = state.preferences;
      const projectId = current.projectId === initialPreferences.projectId && current.projectId && !available.has(current.projectId)
        ? undefined : current.projectId;
      let sessions = current.sessions;
      for (const [id, sessionId] of Object.entries(initialPreferences.sessions)) {
        if (!available.has(id) && sessions[id] === sessionId) sessions = without(sessions, id);
      }
      publish({
        projects: projects.filter(({ id }) => !removed.projects.has(id)),
        sessionLists: retainKeys(state.sessionLists, id => available.has(id)),
        drafts: retainKeys(state.drafts, id => !Object.hasOwn(initialDrafts, id) || available.has(id)),
        preferences: {
          ...current, projectId, sessions,
          projectThinking: current.projectThinking && retainKeys(current.projectThinking,
            id => !Object.hasOwn(initialPreferences.projectThinking ?? {}, id) || available.has(id)),
          reading: retainKeys(current.reading, id => !Object.hasOwn(initialPreferences.reading, id) || available.has(id)),
          reviewPaths: retainKeys(current.reviewPaths, id => !Object.hasOwn(initialPreferences.reviewPaths, id) || available.has(id)),
        },
      });
      saveSelection();
    } catch (error) {
      if (request === projectRequest) publish({ projectsError: readableError(error) });
    }
  }

  async function refreshSessions(projectIds = state.project ? [state.project.id] : []) {
    await Promise.all(projectIds.map(async projectId => {
      const request = ++sessionSequence;
      sessionRequests.set(projectId, request);
      publish({ sessionErrors: without(state.sessionErrors, projectId) });
      try {
        const items = await api.invoke("session:list", { projectId });
        if (sessionRequests.get(projectId) !== request || removed.projects.has(projectId)) return;
        const available = new Set(items.map(({ id }) => id));
        const saved = initialPreferences.sessions[projectId];
        const pendingDraft = state.drafts[projectId]?.[newSessionDraft];
        const pending = pendingDraft?.attempt?.requestId ?? pendingDraft?.pendingRequestId;
        const accepted = pending && available.has(pending) && !removed.sessions.has(pending) ? pending : undefined;
        let drafts = accepted ? acceptStartedDraft(state.drafts, projectId, accepted) : state.drafts;
        const old = initialDrafts[projectId];
        const projectDrafts = drafts[projectId];
        if (old && projectDrafts) {
          const kept = retainKeys(projectDrafts, id => id === newSessionDraft || !Object.hasOwn(old, id) || available.has(id));
          if (kept !== projectDrafts) drafts = Object.keys(kept).length ? { ...drafts, [projectId]: kept } : without(drafts, projectId);
        }
        const current = state.preferences;
        const selected = current.sessions[projectId];
        const sessions = accepted && (selected === newSessionDraft || !selected)
          ? { ...current.sessions, [projectId]: accepted }
          : saved && saved !== newSessionDraft && !available.has(saved) && selected === saved
            ? without(current.sessions, projectId) : current.sessions;
        const positions = current.reading[projectId];
        const savedReading = initialPreferences.reading[projectId];
        const kept = savedReading && positions
          ? retainKeys(positions, id => !Object.hasOwn(savedReading, id) || available.has(id)) : positions;
        const reading = kept === positions ? current.reading
          : kept && Object.keys(kept).length ? { ...current.reading, [projectId]: kept } : without(current.reading, projectId);
        publish({
          sessionLists: { ...state.sessionLists, [projectId]: items.filter(({ id }) => !removed.sessions.has(id)) },
          drafts, preferences: { ...current, sessions, reading },
        });
        saveSelection();
      } catch (error) {
        if (sessionRequests.get(projectId) === request && !removed.projects.has(projectId)) {
          publish({ sessionErrors: { ...state.sessionErrors, [projectId]: readableError(error) } });
        }
      }
    }));
  }

  async function loadModels(useSaved: boolean) {
    const request = ++modelRequest;
    publish({ modelsError: undefined });
    try {
      const catalog = await (useSaved ? api.invoke("model:list", { useSaved: true }) : api.invoke("model:list"));
      if (request === modelRequest) publish({ ...catalog, modelsReady: true, modelsError: undefined });
      return catalog.models;
    } catch (error) {
      if (request === modelRequest) publish({ modelsError: readableError(error) });
      throw error;
    }
  }

  function recordProject(project: Project, moveToFront = false) {
    if (removed.projects.has(project.id)) return;
    const current = state.projects ?? [];
    const projects = !moveToFront && current.some(item => item.id === project.id)
      ? current.map(item => item.id === project.id ? project : item)
      : [project, ...current.filter(item => item.id !== project.id)];
    publish({ projectsError: undefined, projects });
  }

  function recordSession(session: Session, moveToFront = true) {
    const { projectId, id } = session;
    if (removed.projects.has(projectId) || removed.sessions.has(id)) return;
    sessionRequests.delete(projectId);
    const current = state.sessionLists[projectId] ?? [];
    const items = moveToFront ? [session, ...current.filter(item => item.id !== id)]
      : current.map(item => item.id === id ? { ...item, ...session } : item);
    publish({ sessionLists: { ...state.sessionLists, [projectId]: items } });
  }

  async function renameSession(selection: Selection, title: string) {
    const normalized = normalizeSessionTitle(title);
    if (!normalized || removed.projects.has(selection.projectId) || removed.sessions.has(selection.sessionId)) return;
    const session = await api.invoke("session:rename", { ...selection, title: normalized });
    if (removed.projects.has(selection.projectId) || removed.sessions.has(selection.sessionId)) return;
    recordSession(session, false);
    return session;
  }

  async function forkSession(selection: Selection, entryId: number) {
    if (removed.projects.has(selection.projectId) || removed.sessions.has(selection.sessionId)) return;
    const session = await api.invoke("chat:fork", { ...selection, entryId });
    if (removed.projects.has(selection.projectId) || removed.sessions.has(session.id)) return;
    recordSession(session);
    return session;
  }

  function attachStartedSession(session: Session) {
    const { projectId, id } = session;
    if (removed.projects.has(projectId) || removed.sessions.has(id)) return false;
    const active = state.project?.id === projectId && !state.session;
    const draft = state.drafts[projectId]?.[newSessionDraft];
    const accepted = (draft?.attempt?.requestId ?? draft?.pendingRequestId) === id;
    recordSession(session);
    if (accepted) {
      publish({ drafts: acceptStartedDraft(state.drafts, projectId, id) });
      if (active || state.preferences.sessions[projectId] === newSessionDraft) selectSession(projectId, id);
    }
    return active && accepted;
  }

  function forgetRemoval(projectId: string, sessionId: string | undefined, sessionIds: string[]) {
    const ids = new Set(sessionIds);
    for (const id of ids) removed.sessions.add(id);
    if (!sessionId) removed.projects.add(projectId);
    sessionRequests.delete(projectId);
    const current = state.preferences;
    const positions = current.reading[projectId];
    const reading = sessionId && positions ? retainKeys(positions, id => !ids.has(id)) : undefined;
    const drafts = state.drafts[projectId];
    const remaining = sessionId && drafts ? retainKeys(drafts, id => !ids.has(id)) : undefined;
    publish({
      projects: sessionId ? state.projects : state.projects?.filter(project => project.id !== projectId),
      sessionErrors: sessionId ? state.sessionErrors : without(state.sessionErrors, projectId),
      sessionLists: sessionId && state.sessionLists[projectId]
        ? { ...state.sessionLists, [projectId]: state.sessionLists[projectId].filter(item => !ids.has(item.id)) }
        : without(state.sessionLists, projectId),
      drafts: remaining && Object.keys(remaining).length ? { ...state.drafts, [projectId]: remaining } : without(state.drafts, projectId),
      preferences: {
        ...current, projectId: !sessionId && current.projectId === projectId ? undefined : current.projectId,
        sessions: !sessionId || ids.has(current.sessions[projectId]) ? without(current.sessions, projectId) : current.sessions,
        reading: reading && Object.keys(reading).length ? { ...current.reading, [projectId]: reading } : without(current.reading, projectId),
        reviewPaths: sessionId ? current.reviewPaths : without(current.reviewPaths, projectId),
        projectThinking: sessionId || !current.projectThinking ? current.projectThinking : without(current.projectThinking, projectId),
      },
    });
    saveSelection();
  }

  const actions = {
    setPreferences, selectProject, selectSession, openDraft, updateDraft, rememberReading, restoreDrafts,
    recordProject, recordSession, renameSession, forkSession, attachStartedSession, forgetRemoval,
    refreshProjects, refreshSessions,
    refreshModels: () => loadModels(false).catch(() => {}),
    loadSavedModels: () => loadModels(true),
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    actions,
    removed,
  };
}

export type WorkspaceActions = ReturnType<typeof createWorkspace>["actions"];
