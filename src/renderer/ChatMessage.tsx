import { lazy, memo, Suspense, useEffect, useState } from 'react';
import type { ChatMessage, Project, Selection } from '../shared/api';
import { Message as SharedMessage } from '../ui/Message';
import type { MessageDisclosure } from '../ui/message-view';
import type { UiNode } from '../ui/jsx-runtime';
import { Icon } from './Icons';
import { ImageBlock } from './ChatImage';
import { MessageFooter } from './MessageFooter';
import { MessageMarkdown } from './MessageMarkdown';
import { readableError } from './conversation';

const InlineDiff = lazy(() => import('./ReviewPanel').then(({ InlineDiff }) => ({ default: InlineDiff })));

export type ReviewSelection = { path?: string; patch?: string; line?: number };
type ToolBlock = Extract<MessageDisclosure, { type: 'tool' }>;
type ImageNode = Extract<UiNode, { kind: 'image' }>;

const toolIcons = { read: 'eye', write: 'filePlus', edit: 'edit', bash: 'terminal' } as const;

function ToolCard({ block, images, onReview, expanded, onExpand, onCancel, selection }: {
  block: ToolBlock;
  images: ImageNode[];
  onReview: (selection: ReviewSelection) => void;
  expanded?: boolean;
  onExpand: (id: string, expanded: boolean) => void;
  onCancel?: (taskId: number) => Promise<void>;
  selection?: Selection;
}) {
  const [cancellingTask, setCancellingTask] = useState<number>();
  const [cancelError, setCancelError] = useState<string>();
  const { path, target, shell, label, active, status, description, showReview, defaultOpen } = block.view;
  const knownTool = Object.hasOwn(toolIcons, block.name);
  const cancelling = block.cancelling || cancellingTask === block.taskId && cancellingTask !== undefined;
  const open = expanded ?? defaultOpen;
  useEffect(() => {
    if (!active || cancellingTask !== block.taskId) setCancellingTask(undefined);
    setCancelError(undefined);
  }, [active, block.taskId]);

  return (
    <details className="tool-card" open={open} data-command-expanded={shell && expanded === true || undefined}>
      <summary title={target} aria-label={[label, target].filter(Boolean).join(' ')}
        aria-description={active && cancelling ? 'Cancelling' : description} onClick={(event) => {
        event.preventDefault();
        const selection = shell && event.detail > 0 ? window.getSelection() : null;
        if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) return;
        onExpand(block.id, !open);
      }}>
        <span className="tool-icon" title={label}><Icon name={active ? 'spinner' : knownTool ? toolIcons[block.name as keyof typeof toolIcons] : 'file'}
          className={active ? 'tool-spinner' : undefined} /></span>
        {(!knownTool || !target) && <span className="tool-label">{label}</span>}
        {target && <span className={shell ? 'tool-target tool-target--command' : 'tool-target'}>{target}</span>}
        {status && <span className="tool-state" data-status={block.cancelled ? 'cancelled' : block.status} role="status" aria-label={status} title={status}>
          <Icon name={block.cancelled ? 'stop' : block.status === 'error' ? 'alert' : 'check'} width={14} height={14} />
        </span>}
        {active && block.taskId !== undefined && onCancel && <button className="icon-button tool-cancel" type="button"
          aria-label="Cancel this tool" title={cancelling ? 'Cancelling this tool…' : 'Cancel this tool'}
          disabled={Boolean(cancelling)} aria-busy={cancelling || undefined}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.stopPropagation();
              if (event.repeat) event.preventDefault();
            }
          }} onClick={async event => {
            event.preventDefault();
            event.stopPropagation();
            if (event.detail > 1 || cancelling || block.taskId === undefined) return;
            setCancellingTask(block.taskId);
            setCancelError(undefined);
            try { await onCancel(block.taskId); }
            catch (error) {
              setCancelError(readableError(error));
              setCancellingTask(undefined);
              onExpand(block.id, true);
            }
          }}><Icon name={cancelling ? 'spinner' : 'stop'} className={cancelling ? 'tool-spinner' : undefined} width={13} height={13} /></button>}
        <Icon className="tool-caret" name="chevron" width={12} height={12} />
      </summary>
      <div className="tool-detail">
        {cancelError && <div className="tool-action-error" role="alert">{cancelError}</div>}
        {block.patch
          ? <Suspense fallback={<div className="panel-loading" role="status">Loading diff…</div>}>
              <InlineDiff patch={block.patch} onOpen={() => onReview({ path, patch: block.patch })} />
            </Suspense>
          : <>
              {block.output && <pre className="tool-output">{block.output}</pre>}
              {showReview && <button className="inline-action tool-review" type="button"
                onClick={() => onReview({ path })}>Open in Changes <span aria-hidden="true">↗</span></button>}
            </>}
        {images.map(image => <ImageBlock key={image.key} {...image.props} selection={selection} />)}
      </div>
    </details>
  );
}

export const Message = memo(function Message({ message, project, selection, onReview, onFork, toolDisclosure, onToolExpand, onCancelTool }: {
  message: ChatMessage;
  project: Project;
  selection?: Selection;
  onReview: (selection: ReviewSelection) => void;
  onFork?: (entryId: number) => void;
  toolDisclosure: ReadonlyMap<string, boolean>;
  onToolExpand: (id: string, expanded: boolean) => void;
  onCancelTool?: (taskId: number) => Promise<void>;
}) {
  const tree = SharedMessage({ message, selection, api: window.pideck, toolDisclosure, onToolExpand, onCancelTool });
  if (!tree) return null;
  const { view, body } = tree;
  return (
    <article className={`chat-entry chat-entry--${view.role}`} aria-label={view.author} data-message-id={view.id}
      data-tools-only={view.toolOnly || undefined} data-reading-entry={view.readingEntry}>
      <div className="message-content">
        {body.map(node => {
          switch (node.kind) {
            case 'text':
              return <div key={node.key}>{node.props.children}</div>;
            case 'markdown':
              return <MessageMarkdown key={node.key} text={node.props.value} project={project} selection={selection} entryId={view.entryId}
                streaming={view.streaming} onReview={onReview} />;
            case 'image':
              return <ImageBlock key={node.key} {...node.props} selection={selection} />;
            case 'column': {
              const block = node.props.messageBlock;
              if (!block) return null;
              if (block.type === 'thinking') {
                return <details className="thinking" key={node.key}><summary>Thinking</summary><pre>{block.text}</pre></details>;
              }
              const images = node.props.children.filter(child => child.kind === 'image');
              return <ToolCard block={block} images={images} onReview={onReview} key={node.key}
                expanded={toolDisclosure.get(block.id)} onExpand={onToolExpand} onCancel={onCancelTool} selection={selection} />;
            }
          }
        })}
        {view.error && <div className="dialog-error">{view.error}</div>}
      </div>
      {view.footer && <MessageFooter message={message} onFork={onFork} toolOnly={view.toolOnly} />}
    </article>
  );
});
