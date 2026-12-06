import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { AuthFlows } from "../host/auth-flows.js";
import type { ChatWatch } from "../host/chat-watch.js";
import { Runtime } from "../host/runtime.js";
import type { Command, Commands, HostEvent, Pideck, Project, Selection } from "../shared/api.js";

type Options = { dataDir?: string; appVersion?: string; models?: Models };
type Request = { [C in Command]: { command: C; payload: Commands[C][0] } }[Command];
export type TerminalWorkspace = Pideck & {
  addProject(directory: string): Promise<Project>;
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
  dataDir = defaultTerminalWorkspaceDirectory(), appVersion, models,
}: Options = {}): Promise<TerminalWorkspace> {
  const listeners = new Set<(event: HostEvent) => void>();
  const watches = new Map<string, Selection & { watch?: ChatWatch }>();
  const previews = new Map<string, AbortController>();
  let activityWatch: { id: string; dispose: () => void } | undefined;
  let closing: Promise<void> | undefined;
  let disconnected: Error | undefined;
  let recovering: Promise<void> | undefined;
  const credentials = new InMemoryCredentialStore();

  function emit(event: HostEvent) {
    if (!closing) for (const listener of listeners) listener(event);
  }

  function open() {
    return Runtime.open(dataDir, {}, models, credentials, () => {
      disconnected = new Error("The workspace storage disconnected. Reconnect to reopen it.");
      emit({ type: "host:disconnected", message: disconnected.message });
    }, undefined, [], undefined, appVersion, { terminal: true });
  }

  let runtime = await open();
  let auth = new AuthFlows(runtime.models, credentials, (_owner, event) => emit(event));

  function unwatch(id: string) {
    const entry = watches.get(id);
    watches.delete(id);
    entry?.watch?.dispose();
  }

  function disposeObservers() {
    for (const id of watches.keys()) unwatch(id);
    activityWatch?.dispose();
    activityWatch = undefined;
    for (const preview of previews.values()) preview.abort();
    previews.clear();
  }

  async function recover() {
    if (!disconnected) return;
    recovering ??= (async () => {
      disposeObservers();
      await runtime.close().catch(() => {});
      runtime = await open();
      auth = new AuthFlows(runtime.models, credentials, (_owner, event) => emit(event));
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

  async function readReplyImage(payload: Commands["chat:reply-image"][0]) {
    const key = imageKey(payload);
    if (previews.has(key)) throw new Error("This image preview is already opening.");
    const controller = new AbortController();
    previews.set(key, controller);
    try {
      return await runtime.readReplyImage(payload, controller.signal);
    } finally {
      if (previews.get(key) === controller) previews.delete(key);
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
      case "session:create": return runtime.createSession(payload.projectId, payload.title);
      case "session:rename": return runtime.renameSession(payload, payload.title);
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
      case "model:list": return runtime.modelCatalog();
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
      case "chat:reply-image": return readReplyImage(payload);
      case "chat:reply-image-cancel":
        previews.get(imageKey(payload))?.abort();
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
