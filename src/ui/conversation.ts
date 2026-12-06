import { applyImmutable } from "@earendil-works/chord/delta";
import type { ChatGap, ChatView, Pideck, Selection } from "../shared/api";

export function readableError(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

export type Conversation = { view: ChatView | null; watchId?: string; connected: boolean; error: string | null };
export const emptyConversation: Conversation = { view: null, connected: false, error: null };

export function watchConversation(
  api: Pideck,
  selection: Selection,
  readingEntry: () => number | undefined,
  onChange: (conversation: Conversation) => void,
) {
  type Watch = { id: string; sequence: number; view: ChatView | null; requested: Promise<void> };
  const { projectId, sessionId } = selection;
  let current = emptyConversation;
  let disposed = false;
  let repairingGap = false;
  let recovering = false;
  let hostRevision = 0;
  let subscription: Watch | undefined;

  function publish(next: Conversation) {
    if (disposed) return;
    current = next;
    onChange(next);
  }

  function detach() {
    const previous = subscription;
    subscription = undefined;
    if (!previous) return;
    // Release the watch after its registration settles, even if the user has switched sessions.
    void previous.requested.catch(() => undefined)
      .then(() => api.invoke("chat:unwatch", { subscriptionId: previous.id }))
      .catch(() => undefined);
  }

  function disconnect(message: string) {
    detach();
    publish({ ...current, connected: false, error: message });
  }

  function attach() {
    if (disposed) return;
    detach();
    publish({ ...current, connected: false, error: null });
    const id = crypto.randomUUID();
    const watch: Watch = { id, sequence: 0, view: null, requested: Promise.resolve() };
    subscription = watch;
    watch.requested = api.invoke("chat:watch", { ...selection, subscriptionId: id, readingEntryId: readingEntry() });
    void watch.requested.catch((error: unknown) => {
      if (!disposed && subscription === watch) disconnect(readableError(error));
    });
  }

  function repair() {
    if (repairingGap) disconnect("Conversation updates arrived out of order.");
    else {
      repairingGap = true;
      attach();
    }
  }

  const unsubscribe = api.onEvent((event) => {
    if (disposed) return;
    if (event.type === "host:disconnected") {
      disconnect(event.message);
      return;
    }
    if (event.type === "host:restart" || event.type === "host:resume"
      || (event.type === "chat:reset" && event.projectId === projectId && event.sessionId === sessionId)) {
      if (event.type === "host:restart") hostRevision++;
      repairingGap = false;
      attach();
      return;
    }
    if ((event.type !== "chat:update" && event.type !== "chat:error") || !subscription
      || event.subscriptionId !== subscription.id || event.projectId !== projectId || event.sessionId !== sessionId) return;
    if (event.type === "chat:error") {
      disconnect(event.message);
      return;
    }
    if (event.sequence <= subscription.sequence) return;
    if (event.sequence !== subscription.sequence + 1) {
      repair();
      return;
    }

    try {
      const view = "view" in event ? event.view : subscription.view && applyImmutable(subscription.view, event.ops);
      if (!view) {
        repair();
        return;
      }
      repairingGap = false;
      subscription.sequence = event.sequence;
      subscription.view = view;
      publish({ view, watchId: subscription.id, connected: true, error: null });
    } catch {
      repair();
    }
  });

  attach();
  return {
    async loadEarlier(gap?: ChatGap) {
      if (!subscription?.view || !current.connected) throw new Error("Reconnect to load conversation history.");
      await api.invoke("chat:earlier", {
        ...selection, subscriptionId: subscription.id,
        ...(gap ? { gap: { after: gap.after, upTo: gap.upTo } } : {}),
      });
    },
    async retry() {
      if (recovering || disposed) return;
      recovering = true;
      const revision = hostRevision;
      try {
        await api.invoke("host:recover");
        if (hostRevision === revision) {
          repairingGap = false;
          attach();
        }
      } catch (error) {
        publish({ ...current, connected: false, error: readableError(error) });
      } finally {
        recovering = false;
      }
    },
    dispose() {
      disposed = true;
      unsubscribe();
      detach();
    },
  };
}
