/** @jsxImportSource . */
import type { ChatImage, ChatMessage, Pideck, Selection } from '../shared/api';
import { Button, Column, Image, Markdown, Text, type Element, type LayoutProps, type UiNode } from './jsx-runtime';
import { imageLoader, messageView, replyImageLoader, type MessageView } from './message-view';

type Props = {
  message: ChatMessage;
  selection?: Selection;
  api: Pick<Pideck, 'invoke'>;
  toolDisclosure?: ReadonlyMap<string, boolean>;
  onToolExpand?: (id: string, expanded: boolean) => void;
  onCancelTool?: (taskId: number) => void;
};

type MessageNode = Element<'column', LayoutProps> & { view: MessageView; body: UiNode[] };

export function Message({ message, selection, api, toolDisclosure, onToolExpand, onCancelTool }: Props): MessageNode | null {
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
        const title = [tool.label, tool.target, tool.description].filter(Boolean).join(' · ');
        const open = toolDisclosure?.get(id) ?? tool.defaultOpen;
        const output = block.patch ?? block.output;
        return <Column key={id} messageBlock={block} gap={1}>
          {onToolExpand
            ? <Button label={title} selected={open} onPress={() => onToolExpand(id, !open)} />
            : <Text variant="accent">{title}</Text>}
          {tool.active && taskId !== undefined && onCancelTool && <Button label="Cancel this tool" onPress={() => onCancelTool(taskId)}
            disabled={block.cancelling} />}
          {(open || !onToolExpand) && output ? <Text>{output}</Text> : null}
          {block.images?.map((image, index) => imageNode(image, `Output from ${name}`, index))}
        </Column>;
      }
    }
  });

  const children = [<Text variant={view.role === 'user' ? 'label' : 'accent'}>{view.author}</Text>, ...body];
  if (view.error) children.push(<Text variant="status">{view.error}</Text>);
  return {
    kind: 'column',
    key: view.id,
    props: { variant: view.role === 'user' ? 'user-message' : 'message', gap: 1, children },
    view,
    body,
  };
}
