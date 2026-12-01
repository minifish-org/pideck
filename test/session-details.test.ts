import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { validPayload } from "../src/main/validation.js";
import type { ChatView } from "../src/shared/api.js";
import { fauxRuntime, waitForView } from "./support/faux-runtime.js";

function hasText(view: ChatView, text: string): boolean {
  return view.messages.some(message => message.blocks.some(block => block.type === "text" && block.text === text));
}

function holdSummaryUntilAbort(onStart: () => void): FauxResponseFactory {
  return async (_, options) => {
    const signal = options?.signal;
    assert.ok(signal);
    const aborted = signal.aborted ? undefined : once(signal, "abort");
    onStart();
    await aborted;
    return fauxAssistantMessage("The cancelled summary must not be placed.");
  };
}

test("session details IPC requires a scoped selection and bounds compaction instructions", () => {
  const selection = { projectId: randomUUID(), sessionId: randomUUID() };
  assert.equal(validPayload("session:usage", selection), true);
  assert.equal(validPayload("session:usage", { ...selection, sessionId: 1 }), false);
  assert.equal(validPayload("chat:compact", selection), true);
  assert.equal(validPayload("chat:compact", { ...selection, instructions: "x".repeat(2000) }), true);
  for (const instructions of ["x".repeat(2001), "\0", ["unexpected"], null]) {
    assert.equal(validPayload("chat:compact", { ...selection, instructions }), false);
  }
});

test("native session usage and manual compaction preserve history and settle at the run boundary", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "pideck-session-details-"));
  const directory = join(root, "project");
  await mkdir(directory);
  const { faux, open, input } = fauxRuntime(join(root, "data"));
  let runtime = await open();
  const releaseRun = Promise.withResolvers<void>();
  const releaseSummary = Promise.withResolvers<void>();
  try {
    const project = runtime.addProject(directory);
    const session = await runtime.createSession(project.id);
    const selection = { projectId: project.id, sessionId: session.id };
    const unowned = { ...selection, projectId: randomUUID() };
    assert.deepEqual(await runtime.sessionUsage(selection), []);
    await assert.rejects(runtime.sessionUsage(unowned), /Session not found/);
    assert.equal(await runtime.compact(selection), "nothing");

    const earlier = "Earlier working context." + " .".repeat(60_000);
    const later = "More recent working context." + " .".repeat(60_000);
    faux.setResponses([fauxAssistantMessage("Earlier reply."), fauxAssistantMessage("Recent reply.")]);
    for (const [text, reply] of [[earlier, "Earlier reply."], [later, "Recent reply."]]) {
      const answer = waitForView(runtime, selection, view => view.status === "idle" && hasText(view, reply));
      await runtime.send(input(selection, text));
      await answer;
    }
    const usageBefore = await runtime.sessionUsage(selection);
    assert.equal(usageBefore.length, 1);
    assert.equal(usageBefore[0]?.kind, "model");
    assert.equal(usageBefore[0]?.name, "faux/pideck-test-model");
    assert.ok(usageBefore[0].tokens > 0);
    assert.equal(usageBefore[0]?.estimatedUsd, 0);

    const cancelStarted = Promise.withResolvers<void>();
    faux.setResponses([holdSummaryUntilAbort(cancelStarted.resolve)]);
    const cancelled = runtime.compact(selection);
    await cancelStarted.promise;
    assert.equal(runtime.hasActiveWork(), true);
    await assert.rejects(runtime.compact(selection), /already compacting/);
    await runtime.cancel(selection);
    assert.equal(await cancelled, "cancelled");
    assert.deepEqual(await runtime.sessionUsage(selection), usageBefore);

    const runStarted = Promise.withResolvers<void>();
    const summaryStarted = Promise.withResolvers<void>();
    const summary = "This is a manual native summary.";
    const instructions = "Keep the working file names.";
    let usedInstructions = false;
    faux.setResponses([
      async () => {
        runStarted.resolve();
        await releaseRun.promise;
        return fauxAssistantMessage("Overlapping run finished.");
      },
      async request => {
        usedInstructions = JSON.stringify(request.messages).includes(instructions);
        summaryStarted.resolve();
        await releaseSummary.promise;
        return fauxAssistantMessage(summary);
      },
    ]);
    await runtime.send(input(selection, "Keep this request active while compacting."));
    await runStarted.promise;
    let compactSettled = false;
    const compacted = runtime.compact({ ...selection, instructions }).finally(() => { compactSettled = true; });
    await summaryStarted.promise;
    const awaitingPlacement = waitForView(runtime, selection, view => view.status === "running" && view.activity?.kind !== "compacting");
    releaseSummary.resolve();
    await awaitingPlacement;
    assert.equal(compactSettled, false);
    assert.equal(runtime.hasActiveWork(), true);
    releaseRun.resolve();
    assert.equal(await compacted, "compacted");
    assert.equal(usedInstructions, true);
    const compactedUsage = await runtime.sessionUsage(selection);
    assert.ok(compactedUsage[0].tokens > usageBefore[0].tokens);

    await runtime.close();
    runtime = await open();
    const reopened = await waitForView(runtime, selection, view => view.status === "idle");
    assert.ok(hasText(reopened, earlier));
    assert.ok(hasText(reopened, "Overlapping run finished."));
    assert.deepEqual(await runtime.sessionUsage(selection), compactedUsage);

    const response = "One more turn before removal.";
    faux.setResponses([fauxAssistantMessage(response)]);
    const answer = waitForView(runtime, selection, view => view.status === "idle" && hasText(view, response));
    await runtime.send(input(selection, "Newest context." + " .".repeat(60_000)));
    await answer;
    const removeStarted = Promise.withResolvers<void>();
    faux.setResponses([holdSummaryUntilAbort(removeStarted.resolve)]);
    const removedCompaction = runtime.compact(selection);
    await removeStarted.promise;
    const plan = await runtime.removalPlan(selection);
    await runtime.remove(selection, plan.scope);
    assert.equal(await removedCompaction, "cancelled");
    await assert.rejects(runtime.sessionUsage(selection), /Session not found/);
  } finally {
    releaseRun.resolve();
    releaseSummary.resolve();
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
