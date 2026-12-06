import type { ChatBlock, ChatMessage, ChatView, ModelOption, ModelRef, Pideck, Selection, Session, StartChat, Thinking } from "../shared/api";

type ToolBlock = Extract<ChatBlock, { type: 'tool' }>;

export type RunTiming = { startedAt: number; endedAt?: number };

export function formatRunDuration({ startedAt, endedAt }: RunTiming, now = Date.now()) {
  const seconds = Math.max(0, Math.floor(((endedAt ?? now) - startedAt) / 1_000));
  const hours = Math.floor(seconds / 3_600);
  const minutes = String(Math.floor(seconds % 3_600 / 60)).padStart(2, '0');
  return `${hours ? `${hours}:` : ''}${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

const toolPhases: Record<string, string> = {
  read: 'Reading file…', write: 'Writing file…', edit: 'Editing file…', bash: 'Running command…',
};
export function runPhase(messages: ChatMessage[]): { label: string; detail?: string } {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'user') break;
    const active = message.blocks.findLast((block): block is ToolBlock =>
      block.type === 'tool' && (block.status === 'pending' || block.status === 'running'));
    if (active) {
      if (active.status === 'pending') return { label: 'Preparing tool…' };
      const detail = active.arguments?.command ?? active.path;
      return {
        label: Object.hasOwn(toolPhases, active.name) ? toolPhases[active.name] : 'Running tool…',
        detail: typeof detail === 'string' ? detail : undefined,
      };
    }
  }
  const latest = messages.at(-1);
  const output = latest?.role === 'assistant' ? latest.blocks.at(-1) : undefined;
  if (output?.type === 'text' && output.text.trim()) return { label: 'Writing response…' };
  if (output?.type === 'thinking') return { label: 'Thinking…' };
  return { label: 'Waiting for the model…' };
}

export function modelKey(model: ModelRef) {
  return `${model.provider}/${model.id}`;
}

export function resolveModel(catalog: ModelOption[], key?: string) {
  return key ? catalog.find(option => modelKey(option) === key) : catalog.find(option => option.configured);
}

export function selectedModelKey(view: ChatView | null, preferred?: string, fallback?: string) {
  const active = view?.model && modelKey(view.model);
  return conversationBusy(view) ? active : preferred || active || fallback;
}

export function defaultThinking(supported: readonly Thinking[], preferred?: Thinking): Thinking {
  if (preferred && supported.includes(preferred)) return preferred;
  return supported.includes('medium') ? 'medium' : supported.includes('off') ? 'off' : supported[0] ?? 'off';
}

export function conversationBusy(view?: ChatView | null) {
  return view?.status === "running" || view?.status === "cancelling";
}

export function conversationHasContent(view?: ChatView | null) {
  return Boolean(view?.messages.length || view?.hasEarlier || view?.gaps?.length);
}

export function submitMessage(api: Pideck, input: StartChat, selection: undefined, busy: boolean): Promise<Session>;
export function submitMessage(api: Pideck, input: StartChat, selection: Selection, busy: boolean): Promise<void>;
export function submitMessage(api: Pideck, input: StartChat, selection: Selection | undefined, busy: boolean) {
  return selection
    ? api.invoke("chat:send", { ...input, ...selection, delivery: busy ? "follow-up" : "send" })
    : api.invoke("chat:start", input);
}

export function stopConversation(api: Pideck, selection: Selection) {
  return api.invoke("chat:cancel", selection);
}

export function transcriptItems(view?: ChatView | null) {
  const gaps = view?.gaps ?? [];
  return {
    entries: (view?.messages ?? []).map(message => ({
      message,
      gaps: gaps.filter(gap => gap.beforeMessageId === message.id),
    })),
    trailingGaps: gaps.filter(gap => gap.beforeMessageId === undefined),
  };
}
