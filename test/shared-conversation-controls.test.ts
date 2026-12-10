import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatView, ModelOption } from '../src/shared/api';
import { beginQueueEdit, composerState } from '../src/ui/chat-actions';
import { emptyDraft } from '../src/ui/draft';

const primary: ModelOption = {
  id: 'shared-model', name: 'Primary', provider: 'first-account', providerName: 'First Provider',
  configured: true, supportsImages: false, thinking: ['off', 'high'],
};

test('conversation controls stay disabled while the agent changes run state or owns a queue edit', () => {
  const view: ChatView = { messages: [], status: 'idle',
    queued: [{ id: 1, delivery: 'follow-up', preview: 'Draft' }] };
  const options = { models: [primary], connected: true, selection: { projectId: 'project', sessionId: 'session' }, draft: emptyDraft };
  assert.equal(composerState({ ...options, view }).canChooseModel, true);
  assert.equal(composerState({ ...options, view: { ...view, activity: { kind: 'compacting' } } }).canChooseModel, false);
  assert.equal(composerState({ ...options, view, continuing: true }).canChooseModel, false);
  const stopping = composerState({ ...options, view: { ...view, status: 'running' }, stopping: true });
  assert.equal(stopping.canCancelTool, false);
  assert.equal(stopping.canManageQueue, false);
  assert.equal(composerState({ ...options, view: { ...view, status: 'cancelling' } }).canCancelTool, false);

  const edit = beginQueueEdit(emptyDraft, 1).queueEdit!;
  const draft = { ...emptyDraft, queueEdit: { ...edit, text: 'Updated draft' } };
  const pending = composerState({ ...options, view, draft });
  assert.equal(pending.canChooseModel, false);
  assert.equal(pending.inputReadOnly, true);
  assert.equal(pending.canSaveQueue, false);
  const ready = composerState({ ...options, view, draft, queueReady: edit.token });
  assert.equal(ready.inputReadOnly, false);
  assert.equal(ready.canSaveQueue, true);
});
