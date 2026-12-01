import { ROOT_CONVERSATION_ID, type ConversationId, type ConversationQuery, type Cursor, type Harness, type Storage,
  type Tx } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

const context = BACKGROUND_CONTEXT;

async function* conversations(scan: Tx["scanConversations"], query: ConversationQuery) {
  let cursor: Cursor | undefined;
  do {
    const page = await scan(query, 256, cursor);
    yield* page.items;
    cursor = page.next;
  } while (cursor !== undefined);
}

export function conversationClosure(harness: Harness, roots: readonly ConversationId[]): Promise<ConversationId[]> {
  return harness.commit(async tx => {
    const scan: Tx["scanConversations"] = (query, limit, cursor) => tx.scanConversations(query, limit, cursor);
    const ids = new Set(roots);
    for (const id of ids) {
      for await (const fork of conversations(scan, { parentConversationId: id })) ids.add(fork.id);
      for await (const child of conversations(scan, { ownerConversationId: id })) ids.add(child.id);
    }
    return [...ids].sort((left, right) => left - right);
  }, context);
}

export async function reapUnmappedConversations(
  harness: Harness, storage: Storage, isMapped: (id: ConversationId) => boolean,
): Promise<void> {
  const scan: Tx["scanConversations"] = (query, limit, cursor) => storage.scanConversations(query, limit, cursor, context);
  const leaves: ConversationId[] = [];
  for await (const { id, owner } of conversations(scan, {})) {
    if (id === ROOT_CONVERSATION_ID || owner || isMapped(id)) continue;
    const [entries, tasks, submissions, forks, children] = await Promise.all([
      storage.scanEntries({ conversationId: id }, 1, undefined, context),
      storage.scanTasks({ conversationId: id }, 1, undefined, context),
      storage.scanSubmissions({ conversationId: id }, 1, undefined, context),
      scan({ parentConversationId: id }, 1),
      scan({ ownerConversationId: id }, 1),
    ]);
    // A just-created fork can already see its ancestor's history.
    if (entries.items[0]?.conversationId === id || tasks.items.length || submissions.items.length
        || forks.items.length || children.items.length) continue;
    leaves.push(id);
  }
  if (leaves.length) await harness.deleteConversations(leaves, context);
}
