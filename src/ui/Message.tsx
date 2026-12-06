/** @jsxImportSource . */
import type { ChatImage, ChatMessage, Pideck, Selection } from '../shared/api';
import { Button, Column, Image, Markdown, Row, Text, type UiNode } from './jsx-runtime';
import { imageLoader, messageView, replyImageLoader } from './message-view';

export type ReviewSelection = { path?: string; patch?: string; line?: number };

type Props = {
  message: ChatMessage;
  selection?: Selection;
  api: Pick<Pideck, 'invoke'>;
  collapseTools?: boolean;
  retainToolContent?: boolean;
  toolDisclosure?: ReadonlyMap<string, boolean>;
  onToolExpand?: (id: string, expanded: boolean) => void;
  onCancelTool?: (taskId: number) => Promise<void>;
  onFork?: (entryId: number) => void;
  onReview?: (selection: ReviewSelection) => void;
  onCopy?: (text: string) => Promise<void>;
};

export function Message({ message, selection, api, collapseTools, retainToolContent, toolDisclosure,
  onToolExpand, onCancelTool, onFork, onReview, onCopy }: Props): UiNode | null {
  const view = messageView(message);
  if (!view) return null;

  const imageNode = (image: ChatImage, alt: string, key: number) =>
    <Image key={key} image={image} alt={alt} load={imageLoader(api, selection, image)} />;
  const loadReplyImage = !view.streaming ? replyImageLoader(api, selection, view.entryId) : undefined;

  const body = view.blocks.map((block): UiNode => {
    switch (block.type) {
      case 'text': return <Text key={block.key}>{block.text}</Text>;
      case 'markdown': return <Markdown key={block.key} value={block.text} loadImage={loadReplyImage} />;
      case 'image': return imageNode(block.image, block.alt, block.key);
      case 'thinking':
        return <Column key={block.key} messageBlock={block}>
          <Text variant="muted">Thinking</Text>
          <Text variant="muted">{block.text}</Text>
        </Column>;
      case 'tool': {
        const { id, name, taskId, view: tool } = block;
        const title = [tool.label, tool.description, tool.target].filter(Boolean).join(' · ');
        const expanded = toolDisclosure?.get(id);
        const open = expanded ?? (!collapseTools && tool.defaultOpen);
        const output = block.patch ?? block.output;
        const showOutput = open || !onToolExpand || retainToolContent;
        return <Column key={id} messageBlock={block}
          chat={{ area: 'tool', open, expanded, onReveal: onToolExpand && (() => onToolExpand(id, true)) }} variant="tool" gap={1}>
          {onToolExpand && (!collapseTools || output)
            ? <Button label={title} variant="disclosure" chatAction="tool-toggle" selected={open} onPress={() => onToolExpand(id, !open)} />
            : <Text variant="hint">{title}</Text>}
          {tool.active && taskId !== undefined && onCancelTool && <Button label="Cancel this tool" chatAction="tool-cancel"
            onPress={() => onCancelTool(taskId)} disabled={block.cancelling} />}
          {showOutput && output ? <Text chatRole={block.patch ? 'tool-patch' : 'tool-output'}>{output}</Text> : null}
          {showOutput && onReview && Boolean(block.patch || tool.showReview) &&
            <Button label="Open in Changes" chatAction="tool-review" onPress={() => onReview({ path: tool.path, patch: block.patch })} />}
          {block.images?.map((image, index) => imageNode(image, `Output from ${name}`, index))}
        </Column>;
      }
    }
  });

  const assistant = view.role === 'assistant';
  const fork = assistant && onFork && view.entryId !== undefined ? () => onFork(view.entryId!) : undefined;
  const copyParts = view.footer && onCopy ? messageTextParts(message) : [];
  return <Column key={view.id} chat={{ area: 'message', view }}
    variant={view.role === 'user' ? 'user-message' : view.toolOnly ? undefined : 'message'} gap={view.toolOnly ? 0 : 1}>
    <Text chatRole="message-author" variant={view.role === 'user' ? 'label' : view.toolOnly ? 'muted' : 'accent'}>
      {view.toolOnly ? 'Tools' : view.author}
    </Text>
    {body}
    {view.error && <Text chatRole="message-error" variant="status">{view.error}</Text>}
    {view.footer && (onCopy || fork) && <Row chat={{ area: 'footer', assistant, timestamp: message.timestamp, toolOnly: view.toolOnly }} gap={1}>
      {onCopy && <Button label={view.toolOnly ? 'Copy output' : 'Copy message'} chatAction="copy"
        onPress={() => onCopy(copyParts.join('\n\n'))} disabled={copyParts.length <= 1 && !copyParts[0]} />}
      {fork && <Button label="Branch from here" chatAction="fork" onPress={fork} />}
    </Row>}
  </Column>;
}

function messageTextParts(message: ChatMessage) {
  return [...message.blocks.flatMap(block => {
    if (block.type === 'text') return [block.text];
    return block.type === 'tool' && block.output ? [block.output] : [];
  }), ...(message.error ? [message.error] : [])];
}
