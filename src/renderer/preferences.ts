import type { Pideck, Thinking } from '../shared/api';
import { draftRequestId, emptyDraft, maxDraftLength, newSessionDraft } from '../ui/draft';
import type { Attachment, Drafts, QueuedDraftEdit } from '../ui/draft';

export { acceptStartedDraft, completeAttempt, emptyDraft, newSessionDraft, retainKeys, retainQueueEditText, without } from '../ui/draft';
export type { Attachment, Draft, QueuedDraftEdit, SendAttempt } from '../ui/draft';

import { workspaceDefaults } from '../ui/workspace';
import type { ReadingPosition, WorkspacePreferences as Preferences } from '../ui/workspace';

export type { ReadingPosition } from '../ui/workspace';

const preferenceKey = 'pideck.workspace.v1';
const draftKey = 'pideck.draft.v1/';
const identifier = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function validPosition(value: unknown): value is ReadingPosition {
  const { messageId, entryId, offset } = record(value);
  return typeof messageId === 'string' && messageId.length > 0 && messageId.length <= 120
    && typeof entryId === 'number' && Number.isSafeInteger(entryId) && entryId > 0
    && typeof offset === 'number' && Number.isFinite(offset) && Math.abs(offset) <= 10_000_000;
}

export function readPreferences(): Preferences {
  const defaults = workspaceDefaults();
  try {
    const value = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null') as Partial<Preferences> | null;
    if (!value || typeof value !== 'object') return defaults;
    const sessions = value.sessions && typeof value.sessions === 'object'
      ? Object.fromEntries(Object.entries(value.sessions).filter(([, id]) => typeof id === 'string'))
      : {};
    return {
      projectId: typeof value.projectId === 'string' ? value.projectId : undefined,
      sessions,
      navigation: value.navigation !== false,
      navigationWidth: typeof value.navigationWidth === 'number' && Number.isFinite(value.navigationWidth)
        && value.navigationWidth >= 180 && value.navigationWidth <= 400 ? value.navigationWidth : undefined,
      model: typeof value.model === 'string' ? value.model : undefined,
      reading: Object.fromEntries(Object.entries(record(value.reading))
        .filter(([id]) => identifier.test(id))
        .map(([id, sessions]) => [id, Object.fromEntries(Object.entries(record(sessions))
          .filter((item): item is [string, ReadingPosition] => identifier.test(item[0]) && validPosition(item[1])))])),
      reviewPaths: Object.fromEntries(Object.entries(record(value.reviewPaths))
        .filter((item): item is [string, string] => identifier.test(item[0])
          && typeof item[1] === 'string' && item[1].length > 0 && item[1].length <= 4096)),
    };
  } catch {
    return defaults;
  }
}

export function savePreferences(value: Preferences) {
  try {
    localStorage.setItem(preferenceKey, JSON.stringify(value));
  } catch {
    // The workspace still works when local preferences are unavailable.
  }
}

function readQueueEdit(value: unknown): QueuedDraftEdit | undefined {
  const edit = record(value);
  if (!Number.isSafeInteger(edit.id) || Number(edit.id) <= 0 || typeof edit.token !== 'string' || !identifier.test(edit.token)
    || typeof edit.text !== 'string' || edit.text.length > maxDraftLength
    || typeof edit.original !== 'string' || edit.original.length > maxDraftLength || typeof edit.hasImages !== 'boolean') return;
  return { id: Number(edit.id), token: edit.token, text: edit.text, original: edit.original, hasImages: edit.hasImages,
    ...(edit.loading === true ? { loading: true } : {}) };
}

export function readDrafts(): Drafts {
  const drafts: Drafts = {};
  try {
    const keys = new Set<string>();
    for (const storage of [() => localStorage, () => sessionStorage]) {
      try { for (const key of Object.keys(storage())) keys.add(key); } catch { /* Storage is optional. */ }
    }
    for (const key of keys) {
      if (!key.startsWith(draftKey)) continue;
      const [projectId, sessionId, extra] = key.slice(draftKey.length).split('/');
      if (!projectId || !sessionId || extra !== undefined || !identifier.test(projectId)
        || (sessionId !== newSessionDraft && !identifier.test(sessionId))) continue;
      try {
        let saved: Record<string, unknown> = {};
        let savedWindowEdit: unknown;
        try { saved = record(JSON.parse(localStorage.getItem(key) ?? 'null')); } catch { /* Keep the window editor. */ }
        try { savedWindowEdit = JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { /* Keep the ordinary draft. */ }
        const { text = '', requestId, queueEdit: savedEdit, recoveredDrafts: savedRecoveries, attachmentsKey, model, thinking } = saved;
        // Older alternatives may merge into a longer unsent draft. Keep that
        // text across reopening; outgoing messages still have their IPC limit.
        if (typeof text !== 'string') continue;
        const persistentEdit = readQueueEdit(savedEdit);
        const queueEdit = persistentEdit ?? readQueueEdit(savedWindowEdit);
        // Migrate older saved alternatives into visible, unsent text once. Their
        // message identity was never stored, so they cannot reserve queue items.
        const legacyText = Array.isArray(savedRecoveries) ? savedRecoveries.flatMap(value => {
          const { text } = record(value);
          return typeof text === 'string' && text.length > 0 && text.length <= maxDraftLength ? [text] : [];
        }) : [];
        const legacyEdit = record(savedEdit);
        if (!persistentEdit && typeof legacyEdit.text === 'string' && legacyEdit.text.length <= maxDraftLength
          && legacyEdit.text !== legacyEdit.original) legacyText.push(legacyEdit.text);
        const currentText = [...new Set([text, ...legacyText].filter(Boolean))].join('\n\n');
        const imageKey = typeof attachmentsKey === 'string' && identifier.test(attachmentsKey) ? attachmentsKey : undefined;
        const savedModel = typeof model === 'string' && model.length <= 320 && /^[a-z0-9-]+\/.+$/i.test(model) ? model : undefined;
        const savedThinking = typeof thinking === 'string' && ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(thinking)
          ? thinking as Thinking : undefined;
        if (!currentText && !queueEdit && !imageKey && !savedModel && !savedThinking) continue;
        (drafts[projectId] ??= {})[sessionId] = {
          ...emptyDraft, text: currentText,
          pendingRequestId: !legacyText.length && typeof requestId === 'string' && identifier.test(requestId) ? requestId : undefined,
          queueEdit,
          ...(imageKey ? { attachmentsKey: imageKey, imagesUnavailable: true as const } : {}),
          ...(savedModel ? { model: savedModel } : {}),
          ...(savedThinking ? { thinking: savedThinking } : {}),
        };
      } catch {
        // One corrupt record need not prevent other drafts from reopening.
      }
    }
  } catch {
    // The workspace still works when local preferences are unavailable.
  }
  return drafts;
}

// Immutable image snapshots live in the trusted host, not browser storage.
const imageKeys = new WeakMap<Attachment[], Map<string, string>>();
function imageScope(projectId: string, draftId: string) { return `${projectId}/${draftId}`; }
function rememberImages(attachments: Attachment[], projectId: string, draftId: string, key: string) {
  const scopes = imageKeys.get(attachments) ?? new Map<string, string>();
  scopes.set(imageScope(projectId, draftId), key);
  imageKeys.set(attachments, scopes);
}
let imageWrites: Promise<unknown> = Promise.resolve();
const pendingImages = new WeakMap<Attachment[], Map<string, Promise<string>>>();
const draftVersions = new Map<string, number>();

export function flushDraftImages(): Promise<unknown> { return imageWrites; }

export async function persistDraftImages(projectId: string, draftId: string, attachments: Attachment[], api: Pideck = window.pideck): Promise<string> {
  const existing = imageKeys.get(attachments)?.get(imageScope(projectId, draftId));
  if (existing) return existing;
  const scope = imageScope(projectId, draftId);
  const scopes = pendingImages.get(attachments) ?? new Map<string, Promise<string>>();
  const writing = scopes.get(scope);
  if (writing) return writing;
  const key = crypto.randomUUID();
  const pending = imageWrites.catch(() => {}).then(() => api.invoke('draft:images-write', { projectId, draftId, key, images: attachments })).then(() => {
    rememberImages(attachments, projectId, draftId, key);
    return key;
  });
  imageWrites = pending;
  scopes.set(scope, pending);
  pendingImages.set(attachments, scopes);
  try { return await pending; }
  finally { scopes.delete(scope); }
}

export async function hydrateDraftImages(drafts: Drafts, api: Pideck): Promise<Drafts> {
  return Object.fromEntries(await Promise.all(Object.entries(drafts).map(async ([projectId, sessions]) => [projectId,
    Object.fromEntries(await Promise.all(Object.entries(sessions).map(async ([draftId, draft]) => {
      if (!draft.attachmentsKey) return [draftId, draft];
      try {
        const attachments = await api.invoke('draft:images-read', { projectId, draftId, key: draft.attachmentsKey });
        rememberImages(attachments, projectId, draftId, draft.attachmentsKey);
        return [draftId, { ...draft, attachments, imagesUnavailable: undefined }];
      } catch {
        // Keep the saved reference; never silently send a restored image draft as text only.
        return [draftId, { ...draft, imagesUnavailable: true, error: 'Saved draft images could not be restored. Retry or discard them.' }];
      }
    })))
  ])));
}

export function saveDrafts(previous: Drafts, current: Drafts,
  onError?: (projectId: string, draftId: string, error: unknown) => void) {
  for (const projectId of new Set([...Object.keys(previous), ...Object.keys(current)])) {
    const before = previous[projectId] ?? {};
    const after = current[projectId] ?? {};
    if (before === after) continue;
    for (const sessionId of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const next = after[sessionId];
      const prior = before[sessionId];
      const requestId = draftRequestId(next);
      if (next?.text === prior?.text && requestId === draftRequestId(prior) && next?.attachments === prior?.attachments
        && next?.model === prior?.model && next?.thinking === prior?.thinking && next?.imagesUnavailable === prior?.imagesUnavailable
        && next?.queueEdit === prior?.queueEdit) continue;
      const key = `${draftKey}${projectId}/${sessionId}`;
      const version = (draftVersions.get(key) ?? 0) + 1;
      draftVersions.set(key, version);
      function publish(attachmentsKey?: string) {
        if (draftVersions.get(key) !== version) return;
        try {
          if (next && (next.text || next.queueEdit || attachmentsKey || next.model || next.thinking)) {
            localStorage.setItem(key, JSON.stringify({ text: next.text, requestId, queueEdit: next.queueEdit,
              model: next.model, thinking: next.thinking, attachmentsKey }));
          } else localStorage.removeItem(key);
          try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
        } catch {
          onError?.(projectId, sessionId, new Error('The draft could not be saved. Free local storage and try again.'));
        }
      }
      if (next?.attachments.length) {
        const attachmentsKey = imageKeys.get(next.attachments)?.get(imageScope(projectId, sessionId));
        if (attachmentsKey) publish(attachmentsKey);
        else if (typeof window !== 'undefined' && window.pideck) {
          // Publish only committed snapshots. A late migration/write must not
          // replace newer text, restore removed images, or resurrect a deleted draft.
          void persistDraftImages(projectId, sessionId, next.attachments).then(publish, error => {
            if (draftVersions.get(key) === version) onError?.(projectId, sessionId, error);
          });
        } else publish(next.attachmentsKey);
      } else {
        publish(next?.imagesUnavailable ? next.attachmentsKey : undefined);
        if (!next?.imagesUnavailable && (prior?.attachments.length || prior?.attachmentsKey)
          && typeof window !== 'undefined' && window.pideck) {
          imageWrites = imageWrites.catch(() => {}).then(() => window.pideck.invoke('draft:images-write',
            { projectId, draftId: sessionId, key: crypto.randomUUID(), images: [] })).catch(() => {});
        }
      }
    }
  }
}
