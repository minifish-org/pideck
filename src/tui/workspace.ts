import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { AuthFlows } from "../host/auth-flows.js";
import type { ChatWatch } from "../host/chat-watch.js";
import { openWorkspaceCredentials } from "../host/credentials-file.js";
import { Runtime } from "../host/runtime.js";
import { listChanges, readPatch, watchChanges } from "../host/review.js";
import { readMessageFile, resolveMessageFile } from "../host/message-links.js";
import type { Command, Commands, HostEvent, Pideck, Project, RemovalResult, Selection } from "../shared/api.js";
import type { RemovalPreview } from "../shared/transport.js";

type Options = { dataDir?: string; models?: Models; envOnly?: boolean };
type Request = { [C in Command]: { command: C; payload: Commands[C][0] } }[Command];
export type TerminalWorkspace = Pideck & {
  addProject(directory: string): Promise<Project>;
  planProjectRemoval(projectId: string): Promise<RemovalPreview>;
  removeProject(projectId: string, scope: string): Promise<RemovalResult>;
  close(): Promise<void>;
};

export function defaultTerminalWorkspaceDirectory(): string {
  const home = homedir();
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "pideck");
  if (process.platform === "win32") {
    return join(process.env.APPDATA || join(home, "AppData", "Roaming"), "pideck");
  }
  const config = process.env.XDG_CONFIG_HOME;
  return join(config && isAbsolute(config) ? config : join(home, ".config"), "pideck");
}

const owner = 1;

export async function createTerminalWorkspace({
  dataDir = defaultTerminalWorkspaceDirectory(), models, envOnly,
}: Options = {}): Promise<TerminalWorkspace> {
  const listeners = new Set<(event: HostEvent) => void>();
  const watches = new Map<string, Selection & { watch?: ChatWatch }>();
  const previews = new Map<string, { projectId: string; controller: AbortController; read: Promise<unknown> }>();
  let reviewWatch: { projectId: string; subscriptionId: string; controller: AbortController } | undefined;
  let activityWatch: { id: string; dispose: () => void } | undefined;
  let closing: Promise<void> | undefined;
  let disconnected: Error | undefined;
  let recovering: Promise<void> | undefined;

  function emit(event: HostEvent) {
    if (!closing) for (const listener of listeners) listener(event);
  }

  async function open() {
    const credentials = envOnly ? new InMemoryCredentialStore() : () => openWorkspaceCredentials(dataDir);
    const runtime = await Runtime.open(dataDir, {}, models, credentials, () => {
      disconnected = new Error("The workspace storage disconnected. Reconnect to reopen it.");
      emit({ type: "host:disconnected", message: disconnected.message });
    }, undefined, [], undefined, undefined, { terminal: true });
    return { runtime, auth: new AuthFlows(runtime.models, runtime.credentials, (_owner, event) => emit(event)) };
  }

  let { runtime, auth } = await open();

  function unwatch(id: string) {
    const entry = watches.get(id);
    watches.delete(id);
    entry?.watch?.dispose();
  }

  function disposeObservers() {
    for (const id of watches.keys()) unwatch(id);
    activityWatch?.dispose();
    activityWatch = undefined;
    for (const preview of previews.values()) preview.controller.abort();
    previews.clear();
    stopReviewWatch();
  }

  function stopReviewWatch() {
    reviewWatch?.controller.abort();
    reviewWatch = undefined;
  }

  async function watchReview({ projectId, subscriptionId }: Commands["review:watch"][0]) {
    const { directory } = runtime.requireProject(projectId);
    stopReviewWatch();
    const watch = reviewWatch = { projectId, subscriptionId, controller: new AbortController() };
    try {
      await watchChanges(directory, watch.controller.signal, () => {
        emit({ type: "review:changed", projectId, subscriptionId });
      }, () => {
        if (reviewWatch !== watch) return;
        stopReviewWatch();
        emit({ type: "review:watch-error", projectId, subscriptionId });
      });
    } catch {
      if (reviewWatch !== watch) return;
      stopReviewWatch();
      throw new Error("Automatic updates are unavailable.");
    }
  }

  async function recover() {
    if (!disconnected) return;
    recovering ??= (async () => {
      disposeObservers();
      await runtime.close().catch(() => {});
      ({ runtime, auth } = await open());
      disconnected = undefined;
      emit({ type: "host:restart" });
    })().finally(() => { recovering = undefined; });
    return recovering;
  }

  function requireOpen() {
    if (closing) throw new Error("The workspace is closing.");
    if (disconnected) throw disconnected;
  }

  async function watch(payload: Commands["chat:watch"][0]) {
    const { projectId, sessionId, subscriptionId, readingEntryId } = payload;
    unwatch(subscriptionId);
    const entry: Selection & { watch?: ChatWatch } = { projectId, sessionId };
    watches.set(subscriptionId, entry);
    let sequence = 0;
    try {
      const conversation = await runtime.watch({ projectId, sessionId }, view => {
        if (watches.get(subscriptionId) === entry) {
          emit({ type: "chat:update", projectId, sessionId, subscriptionId, sequence: ++sequence, view });
        }
      }, message => {
        if (watches.get(subscriptionId) !== entry) return;
        unwatch(subscriptionId);
        emit({ type: "chat:error", projectId, sessionId, subscriptionId, message });
      }, readingEntryId);
      if (watches.get(subscriptionId) === entry) entry.watch = conversation;
      else conversation.dispose();
    } catch (error) {
      if (watches.get(subscriptionId) === entry) unwatch(subscriptionId);
      throw error;
    }
  }

  async function readPreview<T>(projectId: string, key: string, load: (signal: AbortSignal) => Promise<T>) {
    if (previews.has(key)) throw new Error("This preview is already opening.");
    const controller = new AbortController();
    const read = load(controller.signal);
    const preview = { projectId, controller, read };
    previews.set(key, preview);
    try {
      return await read;
    } finally {
      if (previews.get(key) === preview) previews.delete(key);
    }
  }

  async function removeProject(projectId: string, scope: string) {
    requireOpen();
    const detached = new Set<string>();
    let removed: RemovalResult | undefined;
    try {
      removed = await runtime.remove({ projectId }, scope, async () => {
        if (reviewWatch?.projectId === projectId) stopReviewWatch();
        const jobs = [...previews.values()].filter(preview => preview.projectId === projectId);
        for (const job of jobs) job.controller.abort();
        await Promise.allSettled(jobs.map(job => job.read));
        for (const [subscriptionId, watch] of watches) {
          if (watch.projectId !== projectId) continue;
          detached.add(watch.sessionId);
          unwatch(subscriptionId);
        }
      });
      return removed;
    } finally {
      if (!removed && !disconnected) {
        for (const sessionId of detached) emit({ type: "chat:reset", projectId, sessionId });
      }
    }
  }

  async function dispatch({ command, payload }: Request): Promise<unknown> {
    if (command === "host:recover" && !closing) return recover();
    requireOpen();
    switch (command) {
      case "desktop:ready": return null;
      case "desktop:context": return;
      case "project:list": return runtime.listProjects();
      case "session:list": return runtime.listSessions(payload.projectId);
      case "session:usage": return runtime.sessionUsage(payload);
      case "review:list": return listChanges(runtime.requireProject(payload.projectId).directory);
      case "review:patch": return readPatch(runtime.requireProject(payload.projectId).directory, payload.path);
      case "review:resolve-link":
        return resolveMessageFile(runtime.requireProject(payload.projectId).directory, payload.href);
      case "review:file":
        return readPreview(payload.projectId, fileKey(payload),
          signal => readMessageFile(runtime.requireProject(payload.projectId).directory, payload.path, signal));
      case "review:file-cancel":
        runtime.requireProject(payload.projectId);
        previews.get(fileKey(payload))?.controller.abort();
        return;
      case "review:watch": return watchReview(payload);
      case "review:unwatch":
        if (reviewWatch?.projectId === payload.projectId && reviewWatch.subscriptionId === payload.subscriptionId) stopReviewWatch();
        return;
      case "session:create": return runtime.createSession(payload.projectId, payload.title);
      case "session:rename": return runtime.renameSession(payload, payload.title);
      case "session:remove": {
        const plan = await runtime.removalPlan(payload);
        if (plan.blockingBranches.length) return { blockingBranches: plan.blockingBranches };
        return runtime.remove(payload, plan.scope);
      }
      case "session:watch-activity": {
        activityWatch?.dispose();
        const id = payload.subscriptionId;
        const dispose = runtime.watchSessionActivity(items => emit({ type: "session:activity", subscriptionId: id, items }));
        activityWatch = { id, dispose };
        return;
      }
      case "session:unwatch-activity":
        if (activityWatch?.id === payload.subscriptionId) {
          activityWatch.dispose();
          activityWatch = undefined;
        }
        return;
      case "session:read-activity": return runtime.readSessionActivity(payload, payload.taskId);
      case "draft:images-read": return runtime.readDraftImages(payload);
      case "draft:images-write": return runtime.writeDraftImages(payload);
      case "draft:list": return runtime.listDrafts();
      case "draft:write": return runtime.writeDraft(payload);
      case "draft:import": return runtime.importDrafts(payload);
      case "model:list": return runtime.modelCatalog(payload?.useSaved);
      case "model:providers": return auth.providers();
      case "model:refresh": return auth.refresh(payload.provider);
      case "chat:watch": return watch(payload);
      case "chat:unwatch": return unwatch(payload.subscriptionId);
      case "chat:earlier": {
        const entry = watches.get(payload.subscriptionId);
        if (!entry?.watch || entry.projectId !== payload.projectId || entry.sessionId !== payload.sessionId) {
          throw new Error("This conversation watch is no longer active.");
        }
        return payload.gap ? entry.watch.fillGap(payload.gap) : entry.watch.loadEarlier();
      }
      case "chat:start": return runtime.start(payload);
      case "chat:send": return runtime.send(payload);
      case "chat:cancel": return runtime.cancel(payload);
      case "chat:task-cancel": return runtime.cancelTask(payload);
      case "chat:continue": return runtime.continue(payload);
      case "chat:compact": return runtime.compact(payload);
      case "chat:fork": return runtime.fork(payload, payload.entryId, payload.title);
      case "chat:queue-read": return runtime.readQueuedInput(payload);
      case "chat:queue-edit-start": return runtime.startQueueEdit(payload, owner);
      case "chat:queue-edit-finish": return runtime.finishQueueEdit(payload, owner);
      case "chat:queue-update": return runtime.updateQueuedInput(payload);
      case "chat:image": return runtime.readChatImage(payload);
      case "chat:reply-image":
        return readPreview(payload.projectId, imageKey(payload), signal => runtime.readReplyImage(payload, signal));
      case "chat:reply-image-cancel":
        previews.get(imageKey(payload))?.controller.abort();
        return;
      default:
        throw new Error(`This action is unavailable in the terminal: ${command}.`);
    }
  }

  return {
    platform: process.platform,
    invoke<C extends Command>(command: C, ...[payload]: undefined extends Commands[C][0] ? [Commands[C][0]?] : [Commands[C][0]]) {
      return dispatch({ command, payload } as Request) as Promise<Commands[C][1]>;
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async addProject(directory) {
      requireOpen();
      return runtime.addProject(directory);
    },
    async planProjectRemoval(projectId) {
      requireOpen();
      const { scope, name, directory, sessionCount, blockingBranches } = await runtime.removalPlan({ projectId });
      return { scope, name, directory, sessionCount, blockingBranches };
    },
    removeProject,
    close() {
      closing ??= Promise.resolve().then(async () => {
        await recovering?.catch(() => {});
        listeners.clear();
        disposeObservers();
        try { await runtime.detachQueueEdits(owner); }
        finally { await runtime.close(); }
      });
      return closing;
    },
  };
}

function imageKey({ projectId, sessionId, requestId }: Selection & { requestId: string }): string {
  return JSON.stringify([projectId, sessionId, requestId]);
}

function fileKey({ projectId, requestId }: Commands["review:file-cancel"][0]): string {
  return JSON.stringify([projectId, requestId]);
}
