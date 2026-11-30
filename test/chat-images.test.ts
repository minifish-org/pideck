import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { AssistantEntry, createRegistry, Harness, ToolResultEntry, UserEntry, type ConversationId } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import type { ChatImage, ChatView } from '../src/shared/api';
import { validPayload } from '../src/main/validation';
import { fauxRuntime, waitForView } from './support/faux-runtime';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const widePng = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAEUlEQVR4nGNQbjPDihioJwEAcA8b4XXAbAoAAAAASUVORK5CYII=';

test('new attachments are fitted to the selected model, and invalid attachments leave the request reusable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pideck-fit-images-'));
  const fixture = fauxRuntime(join(root, 'app'), { images: { resize: { maxWidth: 4, maxHeight: 4 } } });
  const runtime = await fixture.open();
  try {
    const project = runtime.addProject(root);
    const { model, thinking } = fixture.input({ projectId: project.id, sessionId: '' }, '');
    const original = { mimeType: 'image/png' as const, data: png };
    const mislabeled = { mimeType: 'image/jpeg' as const, data: widePng };
    const damaged = { mimeType: 'image/png' as const, data: 'AAAA' };
    const start = { projectId: project.id, requestId: randomUUID(), model, thinking, text: 'Review the screenshots.' };

    await assert.rejects(runtime.start({ ...start, images: [mislabeled, damaged] }), /attachment could not be prepared/);
    assert.deepEqual(await runtime.listSessions(project.id), []);
    fixture.faux.setResponses([fauxAssistantMessage('Screenshots received.')]);
    const session = await runtime.start({ ...start, images: [mislabeled, original] });
    const selection = { projectId: project.id, sessionId: session.id };
    const view = await waitForView(runtime, selection, current => current.status === 'idle' && current.messages.length === 2);
    const blocks = view.messages[0]?.blocks;
    assert.deepEqual(blocks?.map(block => block.type), ['text', 'image', 'image']);
    assert.deepEqual(blocks?.[0], { type: 'text', text: start.text });
    const firstImage = blocks?.[1];
    assert.equal(firstImage?.type, 'image');
    assert.equal(firstImage.mimeType, 'image/png');
    const bytes = Buffer.from(firstImage.data, 'base64');
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [4, 2]);
    assert.deepEqual(blocks?.[2], { type: 'image', ...original });
    assert.equal((await runtime.start({ ...start, images: [damaged] })).id, session.id);

    const send = { ...fixture.input(selection, ''), requestId: randomUUID() };
    await assert.rejects(runtime.send({ ...send, images: [damaged] }), /attachment could not be prepared/);
    assert.equal((await waitForView(runtime, selection, () => true)).messages.length, view.messages.length);
    fixture.faux.setResponses([fauxAssistantMessage('Follow-up received.')]);
    await runtime.send({ ...send, images: [original] });
    await waitForView(runtime, selection, current => current.status === 'idle' && current.messages.length === 4);
    await runtime.send({ ...send, images: [damaged] });
    const settled = await waitForView(runtime, selection, () => true);
    assert.equal(settled.messages.filter(message => message.requestId === send.requestId).length, 1);
  } finally { await runtime.close(); await rm(root, { recursive: true, force: true }); }
});

test('deferred user and tool images remain readable after history loading, reopening and forks without exposing other conversations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pideck-chat-images-'));
  const projectDir = join(root, 'project');
  await mkdir(projectDir);
  const data = join(root, 'app');
  const fixture = fauxRuntime(data);
  let runtime = await fixture.open();
  const images = [{ mimeType: 'image/png' as const, data: 'AAAA'.repeat(1_500_000) },
    { mimeType: 'image/png' as const, data: 'BBBB'.repeat(2_000_000) }];
  try {
    const project = runtime.addProject(projectDir);
    const session = await runtime.createSession(project.id);
    const selection = { projectId: project.id, sessionId: session.id };
    await runtime.close();
    // Persist deliberately unfitted attachments as an earlier application could have.
    using metadata = new DatabaseSync(join(data, 'workspace.sqlite'), { readOnly: true });
    const row = metadata.prepare('SELECT conversationId FROM sessions WHERE id = ?').get(session.id);
    assert.ok(row);
    const conversationId = row.conversationId as ConversationId;
    const context = BACKGROUND_CONTEXT;
    const legacy = await Harness.open(await openNodeSqliteStorage(join(data, 'conversations.sqlite')),
      { models: createModels(), registry: createRegistry() }, context);
    try {
      const conversation = await legacy.conversation(conversationId, context);
      assert.ok(conversation);
      await conversation.commit(async tx => {
        const timestamp = Date.now();
        const read = fauxToolCall('read', { path: 'screenshot.png' });
        for (const [index, image] of [images[0]!, images[1]!, images[1]!].entries()) {
          await tx.appendEntry(UserEntry, conversationId, { model: [{ role: 'user', timestamp,
            content: [{ type: 'text', text: `Image ${index}` }, { type: 'image', ...image }] }] });
          if (index === 0) {
            await tx.appendEntry(AssistantEntry, conversationId, { model: [fauxAssistantMessage(read, { stopReason: 'toolUse' })] });
            await tx.appendEntry(ToolResultEntry, conversationId, { data: { diagnostics: [] }, model: [{
              role: 'toolResult', toolCallId: read.id, toolName: read.name, timestamp, isError: false,
              content: [{ type: 'image', mimeType: 'image/png', data: png }],
            }] });
          }
          await tx.appendEntry(AssistantEntry, conversationId, { model: [fauxAssistantMessage(`Done ${index}`)] });
        }
      }, context);
    } finally {
      await legacy.close(context);
    }
    runtime = await fixture.open();
    const deferred = (view: ChatView): ChatImage[] => view.messages.flatMap(message => message.blocks.flatMap(block =>
      block.type === 'image' ? [block] : block.type === 'tool' ? block.images ?? [] : [])).filter(image => image.ref);
    let view = await waitForView(runtime, selection, () => true);
    const refs = deferred(view).map(image => image.ref!);
    assert.equal(refs.length, 2);
    assert.ok(deferred(view).every(image => image.data === ''));
    assert.deepEqual(await runtime.readChatImage({ ...selection, ...refs[0] }), images[0]);
    assert.deepEqual(await runtime.readChatImage({ ...selection, ...refs[1] }), { mimeType: 'image/png', data: png });
    const watch = await runtime.watch(selection, () => {});
    await watch.loadEarlier(); watch.dispose();
    const other = await runtime.createSession(project.id);
    await assert.rejects(runtime.readChatImage({ ...selection, sessionId: other.id, ...refs[0] }), /no longer available/);
    const otherProject = runtime.addProject(root);
    await assert.rejects(runtime.readChatImage({ ...selection, projectId: otherProject.id, ...refs[0] }), /Session not found/);
    await assert.rejects(runtime.readChatImage({ ...selection, ...refs[0], contentIndex: 1000 }), /no longer available/);
    const firstAnswer = view.messages.find(message => message.blocks.some(block => block.type === 'text' && block.text === 'Done 0'))!;
    const branch = await runtime.fork(selection, firstAnswer.entryId!);
    assert.deepEqual(await runtime.readChatImage({ ...selection, sessionId: branch.id, ...refs[0] }), images[0]);
    const lastImageEntry = view.messages.filter(message => message.role === 'user').at(-1)!.entryId!;
    await assert.rejects(runtime.readChatImage({ ...selection, sessionId: branch.id,
      entryId: lastImageEntry, messageIndex: 0, contentIndex: 1 }), /no longer available/);
    await runtime.close(); runtime = await fixture.open();
    view = await waitForView(runtime, selection, () => true);
    assert.deepEqual(deferred(view).map(image => image.ref!), refs);
    assert.deepEqual(await runtime.readChatImage({ ...selection, ...refs[0] }), images[0]);
  } finally { await runtime.close(); await rm(root, { recursive: true, force: true }); }
});

test('historical image IPC accepts only scoped, bounded transcript coordinates', () => {
  const input = { projectId: randomUUID(), sessionId: randomUUID(), entryId: 3, messageIndex: 0, contentIndex: 1 };
  assert.equal(validPayload('chat:image', input), true);
  const invalid: Record<string, unknown>[] = [{ projectId: '../outside' }, { sessionId: '' }, { entryId: 0 },
    { entryId: Number.MAX_SAFE_INTEGER + 1 }, { messageIndex: -1 }, { contentIndex: 0.5 }, { contentIndex: 10_001 }];
  for (const change of invalid) assert.equal(validPayload('chat:image', { ...input, ...change }), false);
});
