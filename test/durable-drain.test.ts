import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTask, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";

const context = BACKGROUND_CONTEXT;
const conversationOwner = { kind: "conversation" } as const;

test("Durable drain finishes the active tool and leaves a competing reservation and the next model step for reopening", { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-durable-drain-"));
  const database = join(directory, "conversation.sqlite");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let toolCalls = 0;
  let pendingCalls = 0;
  const tool = defineTool({
    name: "wait_for_drain", description: "Hold an in-flight Durable tool for the shutdown test.", parameters: obj({}),
    execute: async () => {
      toolCalls++;
      entered.resolve();
      await release.promise;
      return { output: [{ type: "text", text: "Committed tool result" }] };
    },
  });
  const Pending = defineTask<null, { phase: "run" }, null>({
    name: "test.drain.pending", version: 1, initial: () => ({ phase: "run" }),
    phases: {
      run: async (_task, runtime, scope) => {
        pendingCalls++;
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), scope);
      },
    },
    abort: async () => {},
  });
  const planned = Promise.withResolvers<void>();
  let draining: Promise<void> | undefined;
  let pauseAtSnapshot: (() => void) | undefined;
  const registry = createRegistry();
  registry.install(defineExtension({ name: "drain-test", tools: [tool], tasks: [Pending] }));
  const reader = {
    snapshot() {
      const snapshot = registry.snapshot();
      pauseAtSnapshot?.();
      return snapshot;
    },
    subscribe: registry.subscribe.bind(registry),
  };
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  let resumedWithToolResult = false;
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
    (request) => {
      resumedWithToolResult = request.messages.some(message => message.role === "toolResult"
        && message.content.some(item => item.type === "text" && item.text === "Committed tool result"));
      return fauxAssistantMessage("Continued after restart.");
    },
  ]);
  const open = async () => Harness.open(await openNodeSqliteStorage(database), { registry: reader, models }, context);
  let harness: Harness | undefined;
  try {
    const first = harness = await open();
    const conversation = await first.createConversation({
      ownership: { kind: "ownerless" }, agent: { model: { provider: model.provider, modelId: model.id } },
    }, context);
    const submission = await conversation.submit({ type: "input", content: "Run the tool." }, context);
    await entered.promise;

    // A running tool prevents wake() from consulting the registry. The next snapshot comes from planning the new task.
    pauseAtSnapshot = () => {
      pauseAtSnapshot = undefined;
      draining = first.drain(context);
      planned.resolve();
    };
    const pending = await conversation.commit(tx => tx.createTask(Pending, null, { ownership: conversationOwner }), context);
    await planned.promise;
    const inspection = await first.inspect(context);
    assert.equal(inspection.scheduling, "paused");
    assert.equal((await first.getTask(pending, context))?.state.status, "pending");
    assert.equal(pendingCalls, 0);
    first.resume();
    release.resolve();
    await draining;
    assert.equal(faux.state.callCount, 1);
    assert.equal((await first.getTask(pending, context))?.state.status, "pending");
    await first.close(context);

    const reopened = harness = await open();
    const recovered = await reopened.submission(submission.id, context);
    assert.ok(recovered);
    assert.equal((await recovered.wait(context)).status, "done");
    assert.equal((await reopened.waitForTask(pending, context)).state.outcome.status, "completed");
    assert.equal(resumedWithToolResult, true);
    assert.equal(faux.state.callCount, 2);
    assert.equal(toolCalls, 1);
    assert.equal(pendingCalls, 1);
  } finally {
    release.resolve();
    await harness?.close(context);
    await rm(directory, { recursive: true, force: true });
  }
});

test("Durable drain timeout keeps dispatch paused and native close interrupts the outstanding task for recovery", { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pideck-durable-drain-timeout-"));
  const database = join(directory, "conversation.sqlite");
  const entered = Promise.withResolvers<void>();
  let attempts = 0;
  let interrupted = false;
  const Held = defineTask<null, { phase: "run" }, null>({
    name: "test.drain.held", version: 1, initial: () => ({ phase: "run" }),
    phases: {
      run: async (_task, runtime, scope) => {
        if (++attempts === 1) {
          const signal = runtime.signal;
          await new Promise<never>((_, reject) => {
            const abort = () => { interrupted = true; reject(signal.reason); };
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
            entered.resolve();
          });
        }
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), scope);
      },
    },
    abort: async () => {},
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: "drain-timeout-test", tasks: [Held] }));
  const models = createModels();
  const open = async () => Harness.open(await openNodeSqliteStorage(database), { registry, models }, context);
  let harness: Harness | undefined;
  try {
    const first = harness = await open();
    const conversation = await first.root(context);
    const id = await conversation.commit(tx => tx.createTask(Held, null, { ownership: conversationOwner }), context);
    first.resume();
    await entered.promise;

    const deadline = withCancel(context);
    const expired = new Error("Drain deadline elapsed.");
    const timer = setTimeout(() => deadline.cancel(expired), 20);
    try {
      await assert.rejects(first.drain(deadline.context), error => error === expired);
    } finally {
      clearTimeout(timer);
    }
    first.resume();
    assert.equal((await first.inspect(context)).scheduling, "paused");
    assert.equal(interrupted, false, "cancelling the drain alone leaves the running task alive");
    await first.close(context);
    assert.equal(interrupted, true);

    const reopened = harness = await open();
    assert.equal((await reopened.getTask(id, context))?.state.status, "pending");
    assert.equal((await reopened.waitForTask(id, context)).state.outcome.status, "completed");
    assert.equal(attempts, 2);
  } finally {
    await harness?.close(context);
    await rm(directory, { recursive: true, force: true });
  }
});
