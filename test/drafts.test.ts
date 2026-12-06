import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Commands, Pideck, StoredDraftItem } from '../src/shared/api';
import { readDrafts, retainQueueEditText, type Attachment, type Draft } from '../src/renderer/preferences';
import { createDraftWriter, loadStoredDrafts } from '../src/ui/draft-store';
import { editDraftText } from '../src/ui/chat-actions';
import { acceptStartedDraft, emptyDraft, maxDraftLength } from '../src/ui/draft';

const projectId = '17b4acb3-33f5-4924-a16e-d777892a6555';
const sessionId = '2dd96030-16c4-4319-9a8b-6a10258dbf82';
const token = '94001d79-f370-4352-8f52-606ef6831f48'; // Test-only queue edit token. gitleaks:allow
const attachment: Attachment = { data: 'cGljdHVyZQ==', mimeType: 'image/png', name: 'draft.png' };

function storage() {
  return Object.create({
    getItem(this: Record<string, string>, key: string) { return this[key] ?? null; },
    setItem(this: Record<string, string>, key: string, value: string) { this[key] = value; },
  });
}

function fixture(beforeWrite?: (input: Commands['draft:write'][0]) => Promise<void> | undefined) {
  const drafts = new Map<string, StoredDraftItem>();
  const saves: string[] = [];
  const api = { invoke: async (command: string, payload: unknown) => {
    if (command === 'draft:write') {
      const input = payload as Commands['draft:write'][0];
      const checkpoint = beforeWrite?.(input);
      if (checkpoint) await checkpoint;
      const { projectId, draftId, draft } = input;
      const key = `${projectId}/${draftId}`;
      saves.push(JSON.stringify(draft));
      if (draft) drafts.set(key, { projectId, draftId, draft });
      else drafts.delete(key);
    }
    if (command === 'draft:list') return [...drafts.values()];
  } } as unknown as Pideck;
  return { api, saves };
}

function drafts(value: Draft) { return { [projectId]: { [sessionId]: value } }; }
function failed(_projectId: string, _draftId: string, error: unknown): never { throw error; }

test('editing an oversized migrated draft preserves the rest of the text', () => {
  const text = 'a'.repeat(maxDraftLength + 10) + '\nLegacy ending';
  const draft = { ...emptyDraft, text };
  assert.equal(editDraftText(draft, `New input\n${text}`), draft);
  assert.equal(editDraftText(draft, text.slice(1)).text, text.slice(1));

  const queued = { ...draft, queueEdit: { id: 1, token, original: 'Queued message', text, hasImages: false } };
  assert.equal(editDraftText(queued, `New input\n${text}`, 1), queued);
  assert.equal(editDraftText(queued, text.slice(1), 1).queueEdit?.text, text.slice(1));
});

test('a stopped or expired editor keeps unsaved text in the ordinary draft without another draft list', () => {
  const original: Draft = { text: 'Unsent normal draft', attachments: [attachment],
    queueEdit: { id: 1, token, original: 'Queued message', text: 'Revised message', hasImages: false } };
  const kept = retainQueueEditText(original);
  assert.equal(kept.queueEdit, undefined);
  assert.equal(kept.text, 'Unsent normal draft\n\nRevised message');
  assert.equal(kept.attachments, original.attachments);
  assert.equal(retainQueueEditText(kept), kept);
  const empty: Draft = { text: '', attachments: [], queueEdit: original.queueEdit };
  assert.equal(retainQueueEditText(empty).text, 'Revised message');
  assert.equal(retainQueueEditText({ ...original, text: 'Revised message' }).text, 'Revised message');
  assert.equal(retainQueueEditText({ ...empty, queueEdit: { ...original.queueEdit!, text: 'Queued message' } }).text, '');
});

test('legacy browser drafts migrate window-scoped edits and retain recovered text', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const stored = storage();
  const editorStorage = storage();
  Object.defineProperty(globalThis, 'localStorage', { value: stored, configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: editorStorage, configurable: true });
  const key = `pideck.draft.v1/${projectId}/${sessionId}`;
  try {
    const edited = { id: 9, token, original: 'Queued original', text: 'Revised queued draft', hasImages: true };
    stored.setItem(key, JSON.stringify({ text: 'Ordinary draft' }));
    editorStorage.setItem(key, JSON.stringify(edited));
    assert.deepEqual(readDrafts()[projectId][sessionId].queueEdit, edited);
    assert.equal(readDrafts()[projectId][sessionId].text, 'Ordinary draft');

    const pending = { id: 9, token, original: '', text: '', hasImages: false, loading: true };
    stored.setItem(key, JSON.stringify({ text: '', queueEdit: pending }));
    assert.deepEqual(readDrafts()[projectId][sessionId].queueEdit, pending, 'a persistent edit wins over the older window editor');

    const old = { id: 9, original: 'Queued original', text: 'Old unsaved edit', hasImages: false };
    delete editorStorage[key];
    stored.setItem(key, JSON.stringify({
      text: 'Legacy current draft', recoveredDrafts: [{ text: 'Legacy saved draft' }, { text: 'Legacy current draft' }], queueEdit: old,
    }));
    const legacy = readDrafts()[projectId][sessionId];
    assert.equal(legacy.text, 'Legacy current draft\n\nLegacy saved draft\n\nOld unsaved edit');
    assert.equal(legacy.queueEdit, undefined);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    if (windowDescriptor) Object.defineProperty(globalThis, 'sessionStorage', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('image-only drafts, queue intents and model choices use typed host storage without inlining images', async () => {
  const { api, saves } = fixture();
  const writer = createDraftWriter(api);
  const queueEdit = { id: 1, token, original: '', text: '', hasImages: false, loading: true as const };
  const original: Draft = { text: '', attachments: [attachment], attachmentsKey: token,
    model: 'openai/example', thinking: 'high', pendingRequestId: token, queueEdit };
  writer.save({}, drafts(original), failed);
  await writer.flush();
  const reopened = (await loadStoredDrafts(api, 'desktop', {}))[projectId][sessionId];
  assert.equal(reopened.attachmentsKey, token);
  assert.equal(reopened.imagesUnavailable, true, 'a reference alone cannot be sent as an image-free draft');
  assert.equal(reopened.model, original.model);
  assert.equal(reopened.thinking, original.thinking);
  assert.equal(reopened.pendingRequestId, token);
  assert.deepEqual(reopened.queueEdit, queueEdit);
  assert.doesNotMatch(saves.join('\n'), new RegExp(attachment.data));

  const newModel = { ...original, model: 'openai/other', thinking: 'low' as const };
  writer.save(drafts(original), drafts(newModel), failed);
  assert.equal((await loadStoredDrafts(api, 'terminal', {}))[projectId][sessionId].model, newModel.model);

  writer.save(drafts(newModel), {}, failed);
  assert.deepEqual(await loadStoredDrafts(api, 'terminal', {}), {}, 'cleared records do not rehydrate');
});

test('an acknowledged send clears sent images independently of text typed while awaiting the reply', async () => {
  const { completeAttempt, acceptStartedDraft } = await import('../src/renderer/preferences');
  const attempt = { text: 'Sent text', attachments: [{ ...attachment }], requestId: token };
  const draft: Draft = { text: 'Next unsent text', attachments: attempt.attachments, attempt, sending: true };
  assert.equal(completeAttempt(draft, attempt).text, 'Next unsent text');
  assert.deepEqual(completeAttempt(draft, attempt).attachments, []);
  const images = [{ ...attachment, name: 'new.png' }];
  const kept = completeAttempt({ ...draft, text: attempt.text, attachments: images }, attempt);
  assert.equal(kept.text, '');
  assert.equal(kept.attachments, images);
  assert.equal(acceptStartedDraft({ [projectId]: { draft } }, projectId, token)[projectId][token].text, 'Next unsent text');
  assert.deepEqual(acceptStartedDraft({ [projectId]: { draft } }, projectId, token)[projectId][token].attachments, []);
});

test('late image writes cannot replace newer text or resurrect a cleared draft', async () => {
  const { api } = fixture();
  const initial: Draft = { text: 'Old text', attachments: [attachment], attachmentsKey: token };
  const awaiting = Promise.withResolvers<string>();
  const removing = Promise.withResolvers<string>();
  const writer = createDraftWriter(api, (_project, _draft, images) => images[0] === attachment ? token
    : images[0].name === 'later.png' ? removing.promise : awaiting.promise);
  writer.save({}, drafts(initial), failed);
  const changed: Draft = { text: 'Updated images', attachments: [{ ...attachment, name: 'updated.png' }] };
  writer.save(drafts(initial), drafts(changed), failed);
  assert.equal((await api.invoke('draft:list'))[0].draft.attachmentsKey, token);
  const latest: Draft = { ...changed, text: 'Newer text' };
  writer.save(drafts(changed), drafts(latest), failed);
  awaiting.resolve(sessionId);
  await writer.flush();
  const restored = (await api.invoke('draft:list'))[0].draft;
  assert.equal(restored.text, 'Newer text');
  assert.equal(restored.attachmentsKey, sessionId);

  writer.save(drafts(latest), drafts({ text: 'Do not restore me', attachments: [{ ...attachment, name: 'later.png' }] }), failed);
  writer.save(drafts(latest), {}, failed);
  removing.resolve(projectId);
  await writer.flush();
  assert.deepEqual(await api.invoke('draft:list'), []);
});

test('a failed first-send handoff keeps unsent text in the original draft until the new session saves it', async () => {
  const rejectedMove = Promise.withResolvers<void>();
  const retriedMove = Promise.withResolvers<void>();
  let destinationWrites = 0;
  const { api } = fixture(({ draftId }) => {
    if (draftId === sessionId) return ++destinationWrites === 1 ? rejectedMove.promise : retriedMove.promise;
  });
  const errors: string[] = [];
  const writer = createDraftWriter(api);
  const pending: Draft = {
    text: 'Follow-up typed during the first send',
    attachments: [attachment], attachmentsKey: token,
    attempt: { requestId: sessionId, text: 'First send', attachments: [] },
  };
  const previous = { [projectId]: { draft: pending } };
  const next = acceptStartedDraft(previous, projectId, sessionId);
  writer.save({}, previous, failed);
  writer.save(previous, next, (_project, _draft, error) => errors.push(String(error)));
  assert.equal((await api.invoke('draft:list'))[0].draftId, 'draft');
  const moved = writer.flush(projectId, 'draft');
  rejectedMove.reject(new Error('Destination temporarily unavailable'));
  await assert.rejects(moved, /Destination temporarily unavailable/);
  assert.equal((await api.invoke('draft:list'))[0].draft.text, pending.text);
  assert.equal(errors.length, 2);
  const closing = writer.drain();
  retriedMove.resolve();
  await closing;
  const [record] = await api.invoke('draft:list');
  assert.equal(record.draftId, sessionId);
  assert.equal(record.draft.text, pending.text);
  assert.equal(record.draft.attachmentsKey, token);
});

test('draft drain settles other writes before reporting a save failure', async () => {
  const failedWrite = Promise.withResolvers<void>();
  const remaining = Promise.withResolvers<void>();
  const { api } = fixture(({ draftId }) => draftId === sessionId ? failedWrite.promise : remaining.promise);
  const writer = createDraftWriter(api);
  writer.save({}, { [projectId]: {
    [sessionId]: { text: 'Rejected draft', attachments: [] },
    draft: { text: 'Continue writing this draft', attachments: [] },
  } }, () => {});
  let drained = false;
  const drain = writer.drain().finally(() => { drained = true; });
  failedWrite.reject(new Error('Draft write rejected'));
  await new Promise(setImmediate);
  assert.equal(drained, false);
  remaining.resolve();
  await assert.rejects(drain, /Draft write rejected/);
  assert.deepEqual((await api.invoke('draft:list')).map(item => item.draft.text), ['Continue writing this draft']);
});
