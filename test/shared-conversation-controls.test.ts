import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatView, ModelOption, Pideck, Thinking } from '../src/shared/api';
import { beginQueueEdit, composerState } from '../src/ui/chat-actions';
import { emptyDraft } from '../src/ui/draft';
import type { UiNode } from '../src/ui/jsx-runtime';
import { loadPickerModels, ModelPickerView, type ModelLoadState } from '../src/ui/ModelPickerView';
import { queueDrop, QueuedMessagesView, runQueueUpdate, type QueuedMessage, type QueueUpdateState } from '../src/ui/QueuedMessagesView';

function descendants(node: UiNode): UiNode[] {
  if (node.kind === 'row' || node.kind === 'column' || node.kind === 'scrollarea') {
    return [node, ...node.props.children.flatMap(descendants)];
  }
  return [node];
}

const primary: ModelOption = {
  id: 'shared-model', name: 'Primary', provider: 'first-account', providerName: 'First Provider',
  configured: true, supportsImages: false, thinking: ['off', 'high'],
};
const secondary: ModelOption = {
  id: 'another-model', name: 'Secondary', provider: 'other-account', providerName: 'Second Provider',
  configured: true, supportsImages: true, thinking: ['off'],
};

test('shared conversation controls stay disabled while the agent changes run state or owns a queue edit', () => {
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

test('shared model search uses provider keys and waits for the visible query before choosing', () => {
  const chosen: string[] = [];
  const thinking: Thinking[] = [];
  let closed = 0;
  const configured = [primary, secondary, { ...secondary, id: 'no-credential', configured: false }];
  const options = {
    models: configured, selected: primary, thinking: 'off' as const,
    onChoose: (model: ModelOption) => chosen.push(model.id), onQuery: () => {},
    onThinkingChange: (value: Thinking) => thinking.push(value), onClose: () => { closed++; },
  };
  const pending = descendants(ModelPickerView({ ...options, query: 'other-account', resultsQuery: 'first-account' }));
  pending.find(node => node.kind === 'textarea')?.props.onSubmit();
  assert.deepEqual(chosen, []);

  const matched = descendants(ModelPickerView({ ...options, query: 'other-account another' }));
  assert.deepEqual(matched.filter(node => node.kind === 'button' && node.props.modelPicker)
    .map(node => node.kind === 'button' && node.props.label), ['Secondary']);
  matched.find(node => node.kind === 'textarea')?.props.onSubmit();
  assert.deepEqual(chosen, [secondary.id]);
  assert.equal(closed, 1);

  const high = matched.filter(node => node.kind === 'button').find(node => node.props.label === 'High');
  high?.props.onPress();
  assert.deepEqual(thinking, ['high']);
});

test('shared queue controls order steering separately and expose only valid moves', () => {
  const items: QueuedMessage[] = [
    { id: 1, delivery: 'follow-up', preview: 'One' },
    { id: 2, delivery: 'follow-up', preview: 'Two' },
    { id: 3, delivery: 'steer', preview: 'Three' },
  ];
  const updates: unknown[] = [];
  const props = {
    items, canSteer: true, enabled: true, state: {},
    onEdit: () => {}, onUpdate: (id: number, change: unknown) => updates.push({ id, change }),
  };
  const rows = descendants(QueuedMessagesView(props)).flatMap(node => node.kind === 'column' && node.props.queue?.area === 'item'
    ? [{ item: node.props.queue.item, controls: descendants(node).filter(child => child.kind === 'button') }] : []);
  assert.deepEqual(rows.map(({ item }) => item.id), [3, 1, 2]);
  assert.deepEqual(rows[0].controls.map(node => node.props.queue?.kind), ['edit', 'remove']);
  assert.equal(queueDrop([items[2], items[0], items[1]], 1, 3, 'before'), undefined);
  rows[1].controls.find(node => node.props.label === 'Move down')?.props.onPress();
  assert.deepEqual(updates, [{ id: 1, change: { action: 'move', targetId: 2, position: 'after' } }]);

  const held = descendants(QueuedMessagesView({ ...props, items: [{ ...items[0], editing: true }, items[1]] }));
  assert.deepEqual(held.filter(node => node.kind === 'button').map(node => node.props.queue?.kind), ['edit']);
});

test('shared model loading and queue updates serialize requests and publish recovery after failure', async () => {
  const models: ModelLoadState = {};
  let loadCount = 0;
  let settleLoad!: () => void;
  const load = () => {
    loadCount++;
    return new Promise<void>(resolve => { settleLoad = resolve; });
  };
  const initial = loadPickerModels(models, load, () => {});
  await loadPickerModels(models, load, () => {});
  assert.equal(loadCount, 1);
  assert.equal(models.pending, true);
  settleLoad();
  await initial;
  assert.equal(models.pending, false);

  const state: QueueUpdateState = {};
  const selection = { projectId: 'project', sessionId: 'session' };
  const calls: unknown[] = [];
  let rejectUpdate!: (error: Error) => void;
  const api = { invoke: (command: string, payload: unknown) => {
    calls.push({ command, payload });
    return new Promise((_resolve, reject) => { rejectUpdate = reject; });
  } } as Pideck;
  const update = runQueueUpdate(state, api, selection, 1, { action: 'remove' }, () => {});
  await runQueueUpdate(state, api, selection, 2, { action: 'steer' }, () => {});
  assert.deepEqual(calls, [{ command: 'chat:queue-update', payload: { ...selection, id: 1, action: 'remove' } }]);
  assert.equal(state.pending, true);
  rejectUpdate(new Error('Connection lost'));
  await update;
  assert.deepEqual(state, { pending: false, error: 'Connection lost' });
});
