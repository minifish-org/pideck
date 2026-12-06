import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { HostEvent } from "../src/shared/api";
import { DraftFlush } from "../src/main/draft-flush";
import { validPayload } from "../src/main/validation";

test("the desktop draft barrier coalesces close requests and accepts only its owner and acknowledgement", async () => {
  const draftFlush = new DraftFlush();
  const requests: Extract<HostEvent, { type: "desktop:flush-drafts" }>[] = [];
  let settled = false;
  const wait = draftFlush.start(10, event => requests.push(event));
  void wait.then(() => { settled = true; });
  assert.equal(draftFlush.start(10, event => requests.push(event)), wait);
  assert.equal(requests.length, 1);
  assert.equal(draftFlush.waitingFor(10), true);
  assert.equal(draftFlush.waitingFor(11), false);
  const reply = { requestId: requests[0].requestId, saved: true };
  assert.equal(validPayload("desktop:drafts-flushed", reply), true);
  assert.equal(validPayload("desktop:drafts-flushed", { ...reply, saved: 1 }), false);
  assert.equal(validPayload("desktop:drafts-flushed", { ...reply, requestId: "no" }), false);
  draftFlush.acknowledge(11, reply);
  draftFlush.acknowledge(10, { ...reply, requestId: randomUUID() });
  await Promise.resolve();
  assert.equal(settled, false);
  draftFlush.acknowledge(10, reply);
  await wait;
  assert.equal(settled, true);
  assert.equal(draftFlush.waitingFor(10), false);
});

test("renderer failure and timeout fail the draft barrier while retirement releases it immediately", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const draftFlush = new DraftFlush();
  let requestId = "";
  const failed = draftFlush.start(1, event => { requestId = event.requestId; });
  draftFlush.acknowledge(1, { requestId, saved: false });
  await assert.rejects(failed, /could not save its draft changes/);
  const timed = draftFlush.start(1, () => {});
  t.mock.timers.tick(2_000);
  await assert.rejects(timed, /did not finish saving drafts/);
  assert.equal(draftFlush.waitingFor(1), false);
  const crashed = draftFlush.start(2, () => {});
  draftFlush.cancel(2);
  await crashed;
  assert.equal(draftFlush.waitingFor(2), false);
});
