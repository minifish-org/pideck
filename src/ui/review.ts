import type { Pideck, Project, ReviewFile, ReviewPatch } from "../shared/api";
import type { ReviewSelection } from "./Message";

type Selection = ReviewSelection & { version?: number };
type FileList = { files: ReviewFile[]; revision: number; error?: string };
type PatchResult = { revision: number; path: string; value?: ReviewPatch; error?: string };

export function reviewError(cause: unknown) {
  return cause instanceof Error ? cause.message : "Unable to load the project's changes.";
}

function normalizePath(directory: string, path: string | undefined, windows: boolean): string | undefined {
  if (!path) return undefined;
  const format = (value: string) => windows ? value.replaceAll("\\", "/") : value;
  const root = format(directory).replace(/\/$/, "") + "/";
  const value = format(path);
  const scoped = (windows ? value.toLowerCase().startsWith(root.toLowerCase()) : value.startsWith(root))
    ? value.slice(root.length) : value;
  return scoped.replace(/^(?:\.\/)+/, "");
}

export function createReview(api: Pick<Pideck, "invoke" | "onEvent" | "platform">, project: Project, options: {
  selection?: Selection;
  rememberedPath?: string;
  rememberPath?: (path: string | undefined) => void;
  onSelectFile?: (path: string) => void;
} = {}) {
  const listeners = new Set<() => void>();
  let selection = options.selection ?? {};
  const normalize = (path: string | undefined) => normalizePath(project.directory, path, api.platform === "win32");
  let path = !selection.patch ? normalize(selection.path) ?? options.rememberedPath : options.rememberedPath;
  let filter = "";
  let revision = 0;
  let list: FileList | undefined;
  let result: PatchResult | undefined;
  let watchError = false;
  let refreshRequested = false;
  let scope: { projectId: string; subscriptionId: string } | undefined;
  let watchReady = false;
  let unsubscribe: (() => void) | undefined;
  let patchTimer: ReturnType<typeof setTimeout> | undefined;
  let patchToken = 0;
  let rememberedPath = options.rememberedPath;

  function snapshot() {
    const files = list?.files ?? [];
    const requestedPath = normalize(selection.path);
    const showMessagePatch = Boolean(selection.patch);
    const requestedGitPath = showMessagePatch ? undefined : requestedPath;
    const selected = files.find(candidate => candidate.path === path);
    const missingRequestedFile = Boolean(list && !list.error && !selected && requestedGitPath !== undefined && requestedGitPath === path);
    const file = showMessagePatch || missingRequestedFile ? undefined : selected ?? files[0];
    const currentPath = file?.path;
    const currentResult = result?.path === currentPath ? result : undefined;
    const listReady = list?.revision === revision;
    const loading = !listReady || Boolean(currentPath && !list?.error
      && (result?.path !== currentPath || result.revision !== revision));
    return {
      list, file, files, path, filter, revision, selection, watchError, requestedGitPath, listReady, currentPath, currentResult,
      showMessagePatch, missingRequestedFile, messagePath: requestedPath ?? "Edit patch",
      patch: showMessagePatch ? selection.patch : currentResult?.value?.patch,
      loading, readingDiff: loading && currentPath !== undefined && !currentResult,
    };
  }

  let state = snapshot();
  function publish() {
    state = snapshot();
    for (const listener of listeners) listener();
  }

  function remember() {
    const { listReady, showMessagePatch, missingRequestedFile, currentPath } = state;
    if (!listReady || list?.error || showMessagePatch || missingRequestedFile || currentPath === rememberedPath) return;
    rememberedPath = currentPath;
    options.rememberPath?.(currentPath);
  }

  function drainRefresh() {
    if (watchReady && refreshRequested && !state.loading) {
      refreshRequested = false;
      loadList();
    }
  }

  function cancelPatch() {
    patchToken++;
    clearTimeout(patchTimer);
    patchTimer = undefined;
  }

  function loadPatch() {
    cancelPatch();
    const { currentPath, listReady } = state;
    if (!watchReady || !listReady || !currentPath || list?.error) {
      drainRefresh();
      return;
    }
    const token = patchToken;
    const currentRevision = revision;
    const finish = (next: PatchResult) => {
      if (patchToken !== token) return;
      result = next;
      publish();
      drainRefresh();
    };
    patchTimer = setTimeout(() => {
      patchTimer = undefined;
      void api.invoke("review:patch", { projectId: project.id, path: currentPath }).then(
        value => finish({ revision: currentRevision, path: currentPath, value }),
        cause => finish({ revision: currentRevision, path: currentPath, error: reviewError(cause) }),
      );
    }, 70);
  }

  function loadList() {
    cancelPatch();
    const owner = scope;
    const currentRevision = ++revision;
    publish();
    const finish = (next: FileList) => {
      if (scope !== owner || revision !== currentRevision) return;
      list = next;
      if (!next.error && path !== undefined && path !== (!selection.patch ? normalize(selection.path) : undefined)
        && !next.files.some(candidate => candidate.path === path)) path = undefined;
      publish();
      remember();
      loadPatch();
    };
    void api.invoke("review:list", { projectId: project.id }).then(
      files => finish({ files, revision: currentRevision }),
      cause => finish({ files: list?.files ?? [], revision: currentRevision, error: reviewError(cause) }),
    );
  }

  function refresh() {
    refreshRequested = true;
    drainRefresh();
  }

  function close() {
    const previous = scope;
    scope = undefined;
    watchReady = false;
    cancelPatch();
    unsubscribe?.();
    unsubscribe = undefined;
    if (previous) void api.invoke("review:unwatch", previous).catch(() => {});
  }

  function open() {
    close();
    const current = scope = { projectId: project.id, subscriptionId: crypto.randomUUID() };
    watchError = false;
    publish();
    const started = () => {
      if (scope !== current) return;
      watchReady = true;
      refreshRequested = false;
      loadList();
    };
    const failed = () => {
      if (scope !== current) return;
      watchError = true;
      publish();
    };
    unsubscribe = api.onEvent(event => {
      if (event.type === "host:restart" || event.type === "host:resume") {
        queueMicrotask(() => { if (scope === current) open(); });
      }
      if (event.type === "host:disconnected") failed();
      if ((event.type === "review:changed" || event.type === "review:watch-error")
        && event.projectId === current.projectId && event.subscriptionId === current.subscriptionId) {
        if (event.type === "review:changed") refresh();
        else failed();
      }
    });
    void api.invoke("review:watch", current).then(started, () => { failed(); started(); });
  }

  function setSelection(next: Selection, savedPath = rememberedPath) {
    if (normalize(selection.path) === normalize(next.path) && selection.patch === next.patch
      && selection.line === next.line && selection.version === next.version) return;
    selection = next;
    path = (!next.patch ? normalize(next.path) : undefined) ?? savedPath;
    filter = "";
    publish();
    remember();
    loadPatch();
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open, close, refresh, setSelection,
    retry() { if (watchError) open(); else refresh(); },
    selectFile(next: string) {
      if (selection.patch || selection.line !== undefined) {
        selection = { path: next };
        filter = "";
      }
      const changed = state.currentPath !== next || state.showMessagePatch;
      path = next;
      options.onSelectFile?.(next);
      publish();
      remember();
      if (changed) loadPatch();
    },
    setFilter(value: string) {
      if (value === filter) return;
      filter = value;
      publish();
    },
  };
}

export type ReviewController = ReturnType<typeof createReview>;
export type ReviewState = ReturnType<ReviewController["getState"]>;
