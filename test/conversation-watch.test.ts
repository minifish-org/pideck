import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatView, Command, Commands, HostEvent, Pideck } from "../src/shared/api";
import { watchConversation } from "../src/ui/conversation";
import type { Conversation } from "../src/ui/conversation";

test("the shared watch resyncs ordered updates and detaches late registrations", async () => {
  const selection = { projectId: "project", sessionId: "session" };
  const calls: [Command, unknown][] = [];
  const registration = Promise.withResolvers<void>();
  const listeners = new Set<(event: HostEvent) => void>();
  const api: Pideck = {
    platform: "test",
    invoke<C extends Command>(command: C, ...[payload]: undefined extends Commands[C][0] ? [Commands[C][0]?] : [Commands[C][0]]) {
      calls.push([command, payload]);
      return (command === "chat:watch" && calls.length === 1
        ? registration.promise : Promise.resolve()) as Promise<Commands[C][1]>;
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const changes: Conversation[] = [];
  const watch = watchConversation(api, selection, () => 42, value => changes.push(value));
  const watchPayload = (index: number) => calls.filter(([command]) => command === "chat:watch")[index]![1] as Commands["chat:watch"][0];
  const first = watchPayload(0);
  assert.equal(first.readingEntryId, 42);

  const view: ChatView = { status: "running", messages: [] };
  const update = (subscriptionId: string, sequence: number) => {
    for (const listener of listeners) listener({ type: "chat:update", ...selection, subscriptionId, sequence, view });
  };
  update(first.subscriptionId, 1);
  assert.equal(changes.at(-1)?.view, view);
  update(first.subscriptionId, 3);
  assert.equal(changes.at(-1)?.connected, false);

  const second = watchPayload(1);
  assert.notEqual(first.subscriptionId, second.subscriptionId);
  update(first.subscriptionId, 2);
  assert.equal(changes.at(-1)?.connected, false);
  update(second.subscriptionId, 1);
  assert.equal(changes.at(-1)?.watchId, second.subscriptionId);

  await watch.loadEarlier({ after: 2, upTo: 5 });
  assert.deepEqual(calls.at(-1), ["chat:earlier", { ...selection, subscriptionId: second.subscriptionId, gap: { after: 2, upTo: 5 } }]);
  assert.equal(calls.some(([command]) => command === "chat:unwatch"), false);
  watch.dispose();
  registration.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(listeners.size, 0);
  assert.deepEqual(new Set(calls.flatMap(([command, payload]) =>
    command === "chat:unwatch" ? [(payload as Commands["chat:unwatch"][0]).subscriptionId] : [],
  )), new Set([first.subscriptionId, second.subscriptionId]));
});
