import type { DraftImage, StoredQueueEdit, Thinking } from '../shared/api';

export type Attachment = DraftImage;
export type SendAttempt = { text: string; attachments: Attachment[]; requestId: string };
export type QueuedDraftEdit = StoredQueueEdit;

export type Draft = {
  text: string;
  attachments: Attachment[];
  attachmentsKey?: string;
  imagesUnavailable?: true;
  pendingRequestId?: string;
  model?: string;
  thinking?: Thinking;
  attempt?: SendAttempt;
  sending?: boolean;
  reading?: boolean;
  error?: string;
  queueEdit?: QueuedDraftEdit;
};

export const emptyDraft: Draft = { text: '', attachments: [] };
export const newSessionDraft = 'draft';
export const maxDraftLength = 200000;
export const maxDraftImages = 4;
export const maxDraftImageEncoding = 12_000_000;
export const draftImageLimitMessage = 'Attach up to four images with a combined size of 9 MB.';

export type Drafts = Record<string, Record<string, Draft>>;

export function draftTextLimit(current: string) {
  return Math.max(maxDraftLength, current.length);
}

// An interrupted edit can leave unsaved text that belongs in the ordinary draft.
export function retainQueueEditText(draft: Draft): Draft {
  const edit = draft.queueEdit;
  if (!edit) return draft;
  const next = { ...draft, queueEdit: undefined, error: undefined };
  if (edit.text === edit.original || !edit.text.trim()) return next;
  return { ...next, text: draft.text === edit.text ? draft.text : [draft.text, edit.text].filter(Boolean).join('\n\n'), pendingRequestId: undefined };
}

export function completeAttempt(draft: Draft, attempt: SendAttempt): Draft {
  if (draft.attempt?.requestId !== attempt.requestId) return draft;
  return {
    ...draft,
    text: draft.text === attempt.text ? '' : draft.text,
    attachments: draft.attachments === attempt.attachments ? [] : draft.attachments,
    attempt: undefined,
    pendingRequestId: undefined,
    sending: false,
    error: undefined,
  };
}

export function acceptStartedDraft(drafts: Drafts, projectId: string, sessionId: string): Drafts {
  const project = drafts[projectId];
  const draft = project?.[newSessionDraft];
  if (!draft || (draft.attempt?.requestId ?? draft.pendingRequestId) !== sessionId) return drafts;
  const remaining = without(project, newSessionDraft);
  if (draft.attempt) {
    const next = completeAttempt(draft, draft.attempt);
    // Text typed during the first send is the new session's next draft.
    if (next.text || next.attachments.length) remaining[sessionId] = next;
  }
  return Object.keys(remaining).length ? { ...drafts, [projectId]: remaining } : without(drafts, projectId);
}

export function draftRequestId(draft?: Draft): string | undefined {
  return draft?.attempt && draft.attempt.text === draft.text && draft.attempt.attachments === draft.attachments
    ? draft.attempt.requestId : draft?.pendingRequestId;
}

export function retainKeys<T>(items: Record<string, T>, retain: (key: string) => boolean): Record<string, T> {
  const entries = Object.entries(items);
  const kept = entries.filter(([key]) => retain(key));
  return entries.length === kept.length ? items : Object.fromEntries(kept);
}

export function without<T>(items: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(items, key)) return items;
  const remaining = { ...items };
  delete remaining[key];
  return remaining;
}
