import { lazy, Suspense, useEffect, useState } from 'react';
import type { Project, Selection } from '../shared/api';
import type { ReviewSelection } from '../ui/Message';
import type { UiNode } from '../ui/jsx-runtime';
import { Icon } from './Icons';
import { ImageBlock } from './ChatImage';
import { MessageFooter } from './MessageFooter';
import { MessageMarkdown } from './MessageMarkdown';
import { readableError } from './conversation';

export type { ReviewSelection } from '../ui/Message';

const InlineDiff = lazy(() => import('./ReviewPanel').then(({ InlineDiff }) => ({ default: InlineDiff })));
const toolIcons = { read: 'eye', write: 'filePlus', edit: 'edit', bash: 'terminal' } as const;

type Column = Extract<UiNode, { kind: 'column' }>;
type MessageNodesProps = {
  node: Column;
  project: Project;
  selection?: Selection;
  onReview: (selection: ReviewSelection) => void;
};

function ToolCard({ node, selection }: { node: Column; selection?: Selection }) {
  const [cancellingTask, setCancellingTask] = useState<number>();
  const [cancelError, setCancelError] = useState<string>();
  const { chat, messageBlock: block, children } = node.props;
  const taskId = block?.type === 'tool' ? block.taskId : undefined;
  const active = block?.type === 'tool' && block.view.active;
  useEffect(() => {
    if (!active || cancellingTask !== taskId) setCancellingTask(undefined);
    setCancelError(undefined);
  }, [active, taskId]);
  if (chat?.area !== 'tool' || block?.type !== 'tool') return null;

  const { target, shell, label, status, description } = block.view;
  const { open, expanded, onReveal } = chat;
  const knownTool = Object.hasOwn(toolIcons, block.name);
  const actions = children.filter(child => child.kind === 'button');
  const texts = children.filter(child => child.kind === 'text');
  const toggle = actions.find(child => child.props.chatAction === 'tool-toggle');
  const cancel = actions.find(child => child.props.chatAction === 'tool-cancel');
  const review = actions.find(child => child.props.chatAction === 'tool-review');
  const patch = texts.find(child => child.props.chatRole === 'tool-patch');
  const output = texts.find(child => child.props.chatRole === 'tool-output');
  const cancelling = cancel?.props.disabled || cancellingTask === taskId && cancellingTask !== undefined;

  return (
    <details className="tool-card" open={open} data-command-expanded={shell && expanded === true || undefined}>
      <summary title={target} aria-label={[label, target].filter(Boolean).join(' ')}
        aria-description={active && cancelling ? 'Cancelling' : description} onClick={(event) => {
        event.preventDefault();
        const selection = shell && event.detail > 0 ? window.getSelection() : null;
        if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) return;
        toggle?.props.onPress();
      }}>
        <span className="tool-icon" title={label}><Icon name={active ? 'spinner' : knownTool ? toolIcons[block.name as keyof typeof toolIcons] : 'file'}
          className={active ? 'tool-spinner' : undefined} /></span>
        {(!knownTool || !target) && <span className="tool-label">{label}</span>}
        {target && <span className={shell ? 'tool-target tool-target--command' : 'tool-target'}>{target}</span>}
        {status && <span className="tool-state" data-status={block.cancelled ? 'cancelled' : block.status} role="status" aria-label={status} title={status}>
          <Icon name={block.cancelled ? 'stop' : block.status === 'error' ? 'alert' : 'check'} width={14} height={14} />
        </span>}
        {cancel && <button className="icon-button tool-cancel" type="button"
          aria-label={cancel.props.label} title={cancelling ? 'Cancelling this tool…' : cancel.props.label}
          disabled={Boolean(cancelling)} aria-busy={cancelling || undefined}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.stopPropagation();
              if (event.repeat) event.preventDefault();
            }
          }} onClick={async event => {
            event.preventDefault();
            event.stopPropagation();
            if (event.detail > 1 || cancelling) return;
            setCancellingTask(taskId);
            setCancelError(undefined);
            try { await cancel.props.onPress(); }
            catch (error) {
              setCancelError(readableError(error));
              setCancellingTask(undefined);
              onReveal?.();
            }
          }}><Icon name={cancelling ? 'spinner' : 'stop'} className={cancelling ? 'tool-spinner' : undefined} width={13} height={13} /></button>}
        <Icon className="tool-caret" name="chevron" width={12} height={12} />
      </summary>
      <div className="tool-detail">
        {cancelError && <div className="tool-action-error" role="alert">{cancelError}</div>}
        {patch && review
          ? <Suspense fallback={<div className="panel-loading" role="status">Loading diff…</div>}>
              <InlineDiff patch={patch.props.children} onOpen={review.props.onPress} />
            </Suspense>
          : <>
              {(output || patch) && <pre className="tool-output">{output?.props.children ?? patch?.props.children}</pre>}
              {review && <button className="inline-action tool-review" type="button"
                onClick={review.props.onPress}>{review.props.label} <span aria-hidden="true">↗</span></button>}
            </>}
        {children.map(child => child.kind === 'image' && <ImageBlock key={child.key} {...child.props} selection={selection} />)}
      </div>
    </details>
  );
}

export function ChatMessageNodes({ node, project, selection, onReview }: MessageNodesProps) {
  const { chat, children } = node.props;
  if (chat?.area !== 'message') return null;
  const { view } = chat;
  const footer = children.find(child => child.kind === 'row');
  const footerRegion = footer?.props.chat;

  return (
    <article className={`chat-entry chat-entry--${view.role}`} aria-label={view.author} data-message-id={view.id}
      data-tools-only={view.toolOnly || undefined} data-reading-entry={view.readingEntry}>
      <div className="message-content">
        {children.map(child => {
          switch (child.kind) {
            case 'text':
              if (child.props.chatRole === 'message-author') return null;
              if (child.props.chatRole === 'message-error') return <div key="error" className="dialog-error">{child.props.children}</div>;
              return <div key={child.key}>{child.props.children}</div>;
            case 'markdown':
              return <MessageMarkdown key={child.key} text={child.props.value} project={project} selection={selection} entryId={view.entryId}
                streaming={view.streaming} onReview={onReview} />;
            case 'image':
              return <ImageBlock key={child.key} {...child.props} selection={selection} />;
            case 'column':
              if (child.props.messageBlock?.type === 'thinking') {
                return <details className="thinking" key={child.key}><summary>Thinking</summary><pre>{child.props.messageBlock.text}</pre></details>;
              }
              return <ToolCard key={child.key} node={child} selection={selection} />;
            default:
              return null;
          }
        })}
      </div>
      {footer && footerRegion?.area === 'footer' && <MessageFooter {...footerRegion}
        actions={footer.props.children.flatMap(child => child.kind === 'button' ? [child.props] : [])} />}
    </article>
  );
}
