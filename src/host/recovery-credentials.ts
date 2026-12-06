import type { Models } from "@earendil-works/pi-ai/models";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AgentDoc, CompactionTask, GenerationTask, type CompactionCheckpoint, type ConversationId,
  type GenerationCheckpoint, type Harness, type ModelRef,
} from "@earendil-works/pi-durable";
import { QueueEditDoc } from "./queued-input.js";

export async function requireRecoveryCredentials(harness: Harness, models: Models, unlock?: () => Promise<void> | undefined) {
  const context = BACKGROUND_CONTEXT;
  const { tasks, submissions } = await harness.inspect(context);
  const conversations = new Set<ConversationId>();
  const queued = new Set<ConversationId>();
  const required = new Map<string, Set<string>>();

  function addModel({ provider, modelId }: ModelRef) {
    const ids = required.get(provider) ?? new Set<string>();
    ids.add(modelId);
    required.set(provider, ids);
  }

  for (const { record } of tasks) {
    if (record.kind !== GenerationTask.definition.name && record.kind !== CompactionTask.definition.name) continue;
    if (record.abortRequested || record.state.status === "completing" || record.state.status === "terminal") continue;
    conversations.add(record.conversationId);
    const checkpoint = record.state.checkpoint as GenerationCheckpoint | CompactionCheckpoint | undefined;
    if (checkpoint && "model" in checkpoint && checkpoint.model) addModel(checkpoint.model);
    if (checkpoint && "poll" in checkpoint && checkpoint.poll) addModel(checkpoint.poll.model);
  }
  for (const submission of submissions) {
    if (submission.type === "write") continue;
    if (submission.status === "placed") conversations.add(submission.conversationId);
    else if (submission.status === "queued") queued.add(submission.conversationId);
  }
  // An idle conversation can hold inputs after a failed run. Only released
  // edits ask Runtime to place such idle inputs automatically on startup.
  for (const conversation of queued) {
    if (!conversations.has(conversation) && (await harness.snapshot(QueueEditDoc, conversation, context))?.resume) {
      conversations.add(conversation);
    }
  }

  for (const conversation of conversations) {
    const agent = await harness.snapshot(AgentDoc, conversation, context);
    if (!agent?.model) {
      throw new Error("This workspace has unfinished work with no available model. Open it in the desktop app to recover it.");
    }
    addModel(agent.model);
  }

  // Load the local credentials before starting the provider availability timeouts.
  if (required.size) await unlock?.();
  const unavailable = (await Promise.all(Array.from(required, async ([provider, ids]) => {
    const available = await models.getAvailableOfType("chat", provider, { signal: AbortSignal.timeout(2_500) }).catch(() => []);
    const availableIds = new Set(available.map(model => model.id));
    return [...ids].filter(id => !availableIds.has(id)).map(id => `${provider}/${id}`);
  }))).flat();
  if (unavailable.length) {
    throw new Error(`This workspace has unfinished work that needs ${unavailable.join(", ")}. Configure those providers in the terminal or open the desktop app to resume it.`);
  }
}
