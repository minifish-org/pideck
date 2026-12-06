import type { DraftImportSource, Pideck, StoredDraft, StoredDraftItem } from "../shared/api";
import { draftRequestId, emptyDraft, newSessionDraft } from "./draft";
import type { Attachment, Draft, Drafts } from "./draft";

function storedDraft(draft: Draft | undefined, key = draft?.attachmentsKey): StoredDraft | null {
  if (!draft) return null;
  const { text, model, thinking, queueEdit } = draft;
  const attachmentsKey = draft.imagesUnavailable || draft.attachments.length ? key : undefined;
  if (!text && !model && !thinking && !queueEdit && !attachmentsKey) return null;
  return { text, model, thinking, queueEdit, attachmentsKey, pendingRequestId: draftRequestId(draft) };
}

export async function loadStoredDrafts(api: Pideck, source: DraftImportSource, legacy: Drafts): Promise<Drafts> {
  const items: StoredDraftItem[] = [];
  for (const [projectId, drafts] of Object.entries(legacy)) {
    for (const [draftId, value] of Object.entries(drafts)) {
      const draft = storedDraft(value);
      if (draft) items.push({ projectId, draftId, draft });
    }
  }
  await api.invoke("draft:import", { source, items });
  const drafts: Drafts = {};
  for (const { projectId, draftId, draft } of await api.invoke("draft:list")) {
    (drafts[projectId] ??= {})[draftId] = {
      ...emptyDraft, ...draft, ...(draft.attachmentsKey ? { imagesUnavailable: true } : {}),
    };
  }
  return drafts;
}

type ResolveImages = (projectId: string, draftId: string, attachments: Attachment[]) => string | Promise<string>;
type SaveFailure = (projectId: string, draftId: string, error: unknown) => void;

export function createDraftWriter(api: Pideck, resolveImages?: ResolveImages) {
  const versions = new Map<string, number>();
  const pending = new Map<string, Promise<void>>();
  const retries = new Map<string, () => Promise<void>>();
  const attachments = new Set<Promise<unknown>>();

  function save(previous: Drafts, current: Drafts, failed: SaveFailure) {
    for (const projectId of new Set([...Object.keys(previous), ...Object.keys(current)])) {
      const before = previous[projectId] ?? {};
      const after = current[projectId] ?? {};
      if (before === after) continue;
      const accepted = before[newSessionDraft]?.attempt?.requestId;
      const movedTo = accepted && !after[newSessionDraft] && after[accepted] ? accepted : undefined;
      // Publish text typed during the first send into the new session before
      // clearing the old slot. A rejected or interrupted move keeps a copy.
      const draftIds = new Set([...(movedTo ? [movedTo] : []), ...Object.keys(before), ...Object.keys(after)]);
      for (const draftId of draftIds) {
        const next = after[draftId];
        const prior = before[draftId];
        const restoredSameImages = prior?.imagesUnavailable && next?.attachments.length
          && next.attachmentsKey === prior.attachmentsKey && !next.imagesUnavailable;
        if (next?.text === prior?.text && draftRequestId(next) === draftRequestId(prior)
          && (restoredSameImages || next?.attachments === prior?.attachments && next?.imagesUnavailable === prior?.imagesUnavailable)
          && next?.attachmentsKey === prior?.attachmentsKey
          && next?.model === prior?.model && next?.thinking === prior?.thinking
          && next?.queueEdit === prior?.queueEdit) continue;
        const scope = `${projectId}/${draftId}`;
        const version = (versions.get(scope) ?? 0) + 1;
        versions.set(scope, version);
        async function publish(key?: string) {
          if (movedTo && draftId === newSessionDraft) {
            const destination = `${projectId}/${movedTo}`;
            let seen: number | undefined;
            do {
              seen = versions.get(destination);
              await flush(projectId, movedTo);
            } while (seen !== versions.get(destination));
          }
          if (versions.get(scope) === version) {
            await api.invoke("draft:write", { projectId, draftId, draft: storedDraft(next, key) });
          }
        }
        function commit() {
          retries.delete(scope);
          const key = next?.attachments.length && resolveImages ? resolveImages(projectId, draftId, next.attachments)
            : next?.attachmentsKey;
          const write = typeof key === "string" || key === undefined ? publish(key) : key.then(publish);
          pending.set(scope, write);
          function stopTracking() {
            if (pending.get(scope) === write) pending.delete(scope);
          }
          void write.then(stopTracking, error => {
            stopTracking();
            if (versions.get(scope) === version) {
              retries.set(scope, commit);
              failed(projectId, draftId, error);
            }
          });
          return write;
        }
        commit();
      }
    }
  }

  function flush(projectId?: string, draftId?: string) {
    if (projectId && draftId) {
      const scope = `${projectId}/${draftId}`;
      return pending.get(scope) ?? retries.get(scope)?.() ?? Promise.resolve();
    }
    for (const retry of [...retries.values()]) retry();
    return Promise.all(pending.values());
  }

  function trackAttachment<T>(operation: Promise<T> | undefined) {
    if (!operation) return;
    attachments.add(operation);
    const forget = () => { attachments.delete(operation); };
    void operation.then(forget, forget);
    return operation;
  }

  async function drain() {
    // Reading or staging an image can finish before its draft's reference has
    // even joined the writer. Keep the draft subscription alive through both.
    do {
      await Promise.allSettled(attachments);
      for (const retry of [...retries.values()]) retry();
      const writes = [...pending];
      const results = await Promise.allSettled(writes.map(([, write]) => write));
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected" && retries.has(writes[index][0])) throw result.reason;
      }
    } while (attachments.size || pending.size || retries.size);
  }

  return { save, flush, drain, trackAttachment };
}
