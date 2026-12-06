import type { ChatBlock, ChatImage, ChatMessage, Pideck, Selection } from '../shared/api';
import { localMessageImagePath } from '../shared/message-links';

type ToolBlock = Extract<ChatBlock, { type: 'tool' }>;

export type ToolView = {
  path: string | undefined;
  target: string | undefined;
  shell: boolean;
  label: string;
  active: boolean;
  status: string | undefined;
  description: string | undefined;
  showReview: boolean;
  defaultOpen: boolean;
};

export type MessageDisclosure =
  | { type: 'thinking'; text: string; key: number }
  | (ToolBlock & { view: ToolView; key: string });

export type MessageBlock =
  | { type: 'text' | 'markdown'; text: string; key: number }
  | { type: 'image'; image: ChatImage; alt: string; key: number }
  | MessageDisclosure;

export type MessageView = {
  id: string;
  role: ChatMessage['role'];
  author: string;
  entryId: number | undefined;
  readingEntry: number | string | undefined;
  toolOnly: boolean;
  streaming: boolean;
  footer: boolean;
  blocks: MessageBlock[];
  error: string | undefined;
};

const toolLabels = new Map([['read', 'Read'], ['write', 'Write'], ['edit', 'Edit'], ['bash', 'Shell']]);

export function toolView(block: ToolBlock): ToolView {
  const command = block.arguments?.command;
  const argumentPath = block.arguments?.path;
  const path = block.path ?? (typeof argumentPath === 'string' ? argumentPath : undefined);
  const shell = block.name === 'bash';
  const active = block.status === 'pending' || block.status === 'running';
  const status = block.cancelled ? 'Cancelled' : block.status === 'error' ? 'Failed'
    : shell && block.status === 'done' ? 'Succeeded' : undefined;
  const output = block.output?.trimEnd();
  const shortOutput = output && output.length <= 420 && output.split('\n', 7).length <= 6;
  return {
    path,
    target: typeof command === 'string' ? command : path,
    shell,
    label: toolLabels.get(block.name) ?? block.name,
    active,
    status,
    description: active ? block.cancelling ? 'Cancelling' : block.status === 'running' ? 'Running' : 'Queued' : status,
    showReview: (block.name === 'edit' || block.name === 'write') && Boolean(path) && block.status === 'done',
    defaultOpen: Boolean(block.patch || block.status === 'error' || (shell && (active || shortOutput))),
  };
}

export function messageView(message: ChatMessage): MessageView | undefined {
  const { id, role, entryId, error } = message;
  if (role === 'assistant' && !message.blocks.length && !error) return;
  return {
    id,
    role,
    author: role === 'user' ? 'You' : 'Pideck',
    entryId,
    readingEntry: entryId ?? /^(\d+):\d+$/.exec(id)?.[1],
    toolOnly: role === 'assistant' && message.blocks.some(block => block.type === 'tool')
      && message.blocks.every(block => block.type === 'tool' || block.type === 'thinking'),
    streaming: id === 'live-assistant',
    footer: role === 'user' || message.completed === true,
    blocks: message.blocks.flatMap((block, key): MessageBlock[] => {
      switch (block.type) {
        case 'text': return [{ type: role === 'user' ? 'text' : 'markdown', text: block.text, key }];
        case 'thinking': return block.text ? [{ ...block, type: 'thinking', key }] : [];
        case 'image': return [{ type: 'image', image: block, alt: 'Attached image', key }];
        case 'tool': return [{ ...block, view: toolView(block), key: block.id }];
      }
    }),
    error,
  };
}

export function imageLoader(api: Pick<Pideck, 'invoke'>, selection: Selection | undefined, { ref }: ChatImage) {
  if (selection && ref) return () => api.invoke('chat:image', { ...selection, ...ref });
}

export function replyImageLoader(api: Pick<Pideck, 'invoke'>, selection?: Selection, entryId?: number) {
  if (!selection || entryId === undefined) return;
  return (href: string) => {
    if (!localMessageImagePath(href)) return Promise.reject(new Error('This link is not a local reply image.'));
    return api.invoke('chat:reply-image', { ...selection, entryId, href, requestId: crypto.randomUUID() });
  };
}
