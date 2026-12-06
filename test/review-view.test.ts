import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Command, Commands, HostEvent, Pideck, ReviewFile, ReviewPatch } from "../src/shared/api";
import type { UiNode } from "../src/ui/jsx-runtime";
import { createReview } from "../src/ui/review";
import { ReviewView } from "../src/ui/ReviewView";

const project = { id: "project", name: "Review fixture", directory: "/fixture", createdAt: 0 };

async function until(predicate: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for the shared review");
    await delay(5);
  }
}

function findFile(node: UiNode, path: string): Extract<UiNode, { kind: "button" }> | undefined {
  if (node.kind === "button" && node.props.review?.action === "file" && node.props.review.file.path === path) return node;
  return node.kind === "column" || node.kind === "row" ? node.props.children.map(child => findFile(child, path)).find(Boolean) : undefined;
}

test("shared review selection excludes stale patches and refreshes its current file after watch events", async () => {
  const lists: PromiseWithResolvers<ReviewFile[]>[] = [];
  const patches: (PromiseWithResolvers<ReviewPatch> & { path: string })[] = [];
  const listeners = new Set<(event: HostEvent) => void>();
  const watches: Commands["review:watch"][0][] = [];
  const unwatch: Commands["review:unwatch"][0][] = [];
  const remembered: (string | undefined)[] = [];
  const api = {
    platform: "test",
    async invoke(command: Command, payload?: unknown) {
      switch (command) {
        case "review:watch": watches.push(payload as Commands["review:watch"][0]); return;
        case "review:unwatch": unwatch.push(payload as Commands["review:unwatch"][0]); return;
        case "review:list": {
          const list = Promise.withResolvers<ReviewFile[]>();
          lists.push(list);
          return list.promise;
        }
        case "review:patch": {
          const patch = { ...Promise.withResolvers<ReviewPatch>(), path: (payload as Commands["review:patch"][0]).path };
          patches.push(patch);
          return patch.promise;
        }
        default: throw new Error("Unexpected review command");
      }
    },
    onEvent(listener: (event: HostEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  } as Pick<Pideck, "invoke" | "onEvent" | "platform">;
  const emit = (event: HostEvent) => { for (const listener of listeners) listener(event); };
  const files = [{ path: "a.txt", status: " M" }, { path: "b.txt", status: " M" }];
  const review = createReview(api, project, { rememberPath: path => remembered.push(path) });
  try {
    review.open();
    await until(() => lists.length === 1);
    lists[0].resolve(files);
    await until(() => patches.length === 1);
    assert.equal(patches[0].path, "a.txt");
    const file = findFile(ReviewView({ state: review.getState(), review }), "b.txt");
    assert.ok(file);
    file.props.onPress();
    await until(() => patches.length === 2);
    assert.equal(patches[1].path, "b.txt");
    patches[0].resolve({ patch: "stale revision for a" });
    assert.equal(review.getState().patch, undefined);
    emit({ ...watches[0], type: "review:changed" });
    emit({ ...watches[0], type: "review:changed" });
    assert.equal(lists.length, 1);
    patches[1].resolve({ patch: "initial patch for b" });
    await until(() => lists.length === 2);
    assert.equal(review.getState().patch, "initial patch for b");
    lists[1].resolve(files);
    await until(() => patches.length === 3);
    assert.equal(patches[2].path, "b.txt");
    patches[2].resolve({ patch: "new patch for b" });
    await until(() => review.getState().patch === "new patch for b");
    assert.deepEqual(remembered, ["a.txt", "b.txt"]);

    emit({ type: "host:restart" });
    await until(() => watches.length === 2 && lists.length === 3);
    assert.equal(listeners.size, 1);
    assert.deepEqual(unwatch, [watches[0]]);
    review.close();
    lists[2].resolve([]);
    await delay(0);
    assert.equal(review.getState().patch, "new patch for b");
    assert.deepEqual(unwatch, watches);
  } finally {
    review.close();
  }
});
