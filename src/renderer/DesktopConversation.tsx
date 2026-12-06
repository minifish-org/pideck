import { Fragment } from 'react';
import type { ClipboardEventHandler, ReactNode, RefObject, UIEventHandler } from 'react';
import type { Project, Selection } from '../shared/api';
import type { ReviewSelection } from '../ui/Message';
import type { ButtonProps, ChatOutletName, LayoutProps, UiNode } from '../ui/jsx-runtime';
import { ChatMessageNodes } from './ChatMessage';
import { DesktopAttachments } from './DraftAttachments';
import { Icon } from './Icons';
import { RunClock } from './RunClock';

type DesktopFields = {
  project: Project;
  selection?: Selection;
  onReview: (selection: ReviewSelection) => void;
  outlets: Partial<Record<ChatOutletName, ReactNode>>;
  scroll: RefObject<HTMLDivElement | null>;
  thread: RefObject<HTMLDivElement | null>;
  form: RefObject<HTMLFormElement | null>;
  textarea: RefObject<HTMLTextAreaElement | null>;
  runState: RefObject<HTMLDivElement | null>;
  onScroll: UIEventHandler<HTMLDivElement>;
  onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
  cancelEdit?: () => void;
};

function button({ chatAction, disabled, label, onPress, pending }: ButtonProps) {
  switch (chatAction) {
    case 'latest':
      return <button className="chat-jump" type="button" aria-label="Latest" title={label}
        onClick={onPress}><Icon name="arrowDown" /></button>;
    case 'reconnect':
      return <button className="button" type="button" onClick={onPress}>{label}</button>;
    case 'history':
      return <button className="button history-button" type="button" disabled={disabled} onClick={onPress}>{label}</button>;
    case 'cancel-edit':
      return <button className="icon-button" type="button" aria-label={label} title="Cancel editing (Esc)" disabled={disabled}
        onClick={onPress}><Icon name="close" /></button>;
    case 'save-edit':
      return <button className="button button--primary queue-save-button" type="submit" aria-label={label}
        title={`${label} (Enter)`} disabled={disabled} aria-busy={pending || undefined}>
        <Icon name={pending ? 'spinner' : 'check'} />
      </button>;
    case 'send':
      return <button className="button button--primary send-button" type="submit" aria-label={label}
        title={`${label} (Enter)`} disabled={disabled}><Icon name={label === 'Send' ? 'arrowUp' : 'queue'} width={17} height={17} /></button>;
    default:
      return <button type="button" disabled={disabled} onClick={onPress}>{label}</button>;
  }
}

function runStatus(props: LayoutProps, desktop: DesktopFields) {
  const { chat, children } = props;
  if (chat?.area !== 'run') return null;
  const state = children.find(child => child.kind === 'column');
  const control = children.find(child => child.kind === 'button')?.props;
  const clockNode = children.find(child => child.kind === 'text' && child.props.clock);
  const clock = clockNode?.kind === 'text' ? clockNode.props.clock : undefined;
  const continuing = control?.chatAction === 'continue';
  const hasStatus = state?.props.children.some(node => node.kind === 'text' && node.props.chatRole === 'run-status');
  return <div className="composer-run" data-run-state={chat.state ?? 'completed'}>
    <div className="run-state" ref={desktop.runState}
      role={hasStatus ? chat.error || chat.state === 'failed' ? 'alert' : 'status' : undefined}>
      {chat.active && !chat.error && <span className="run-state-dot" />}
      {state && renderChildren(state.props.children, desktop)}
    </div>
    {clock && <RunClock {...clock} />}
    {control && <button className="composer-run-control" data-action={continuing ? 'continue' : 'cancel'} type="button"
      title={continuing ? 'Continue unfinished work' : chat.cancelScope ? `Cancel run. ${chat.cancelScope}` : 'Cancel run'}
      aria-label={continuing ? 'Continue run' : 'Cancel run'}
      disabled={control.disabled} aria-busy={chat.pending || undefined}
      onKeyDown={event => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      }} onClick={event => {
        if (event.detail <= 1) control.onPress();
      }}><Icon name={continuing ? 'play' : 'stop'} /></button>}
  </div>;
}

function renderChildren(nodes: readonly UiNode[], desktop: DesktopFields) {
  return nodes.map((node, index) => <Fragment key={node.key ?? index}>{renderNode(node, desktop)}</Fragment>);
}

function renderNode(node: UiNode, desktop: DesktopFields): ReactNode {
  switch (node.kind) {
    case 'row':
    case 'column': {
      if (node.props.attachments) return <DesktopAttachments tree={node} />;
      const { chat, children } = node.props;
      switch (chat?.area) {
        case 'conversation':
          return <main className={`chat${chat.empty ? ' chat--empty' : ''}`} aria-label="Conversation">{renderChildren(children, desktop)}</main>;
        case 'connection':
          return <div className={`notice ${chat.alert ? '' : 'notice--info'}`} role={chat.alert ? 'alert' : 'status'}>
            <Icon name={chat.alert ? 'alert' : 'chat'} />{renderChildren(children, desktop)}
          </div>;
        case 'thread':
          return <div className="chat-thread" ref={desktop.thread}>{renderChildren(children, desktop)}</div>;
        case 'welcome':
          return <div className="chat-welcome">{renderChildren(children, desktop)}</div>;
        case 'history-error':
          return <div className="notice" role="alert"><Icon name="alert" />{renderChildren(children, desktop)}</div>;
        case 'turn':
          return <div className={`chat-turn chat-turn--${chat.role}`}>{renderChildren(children, desktop)}</div>;
        case 'message':
          return node.kind === 'column' && <ChatMessageNodes node={node} project={desktop.project} selection={desktop.selection} onReview={desktop.onReview} />;
        case 'jump':
          return <div className="chat-jump-anchor">{renderChildren(children, desktop)}</div>;
        case 'composer':
          return <div className="composer-wrap">{renderChildren(children, desktop)}</div>;
        case 'outlet':
          return desktop.outlets[chat.name];
        case 'run':
          return runStatus(node.props, desktop);
        case 'form':
          return <form className="composer" ref={desktop.form} onSubmit={event => {
            event.preventDefault();
            chat.onSubmit();
          }}>{renderChildren(children, { ...desktop, cancelEdit: chat.onCancelEdit })}</form>;
        case 'controls':
          return <div className="composer-controls">{renderChildren(children, desktop)}</div>;
        case 'actions':
          return <div className="composer-actions">
            {children.some(child => child.kind === 'button' && child.props.chatAction === 'save-edit')
              ? <div className="queue-edit-actions" role="group" aria-label="Queue edit actions">{renderChildren(children, desktop)}</div>
              : renderChildren(children, desktop)}
          </div>;
        case 'status':
          return <div className="composer-status" role="status">{renderChildren(children, desktop)}</div>;
        default:
          return renderChildren(children, desktop);
      }
    }
    case 'scrollarea':
      return <div className={`chat-scroll${node.props.chat?.empty ? ' chat-scroll--empty' : ''}`} ref={desktop.scroll}
        onScroll={desktop.onScroll}>{renderChildren(node.props.children, desktop)}</div>;
    case 'button':
      return button(node.props);
    case 'text': {
      const { chatRole, children } = node.props;
      switch (chatRole) {
        case 'heading': return <h1>{children}</h1>;
        case 'welcome-hint': return <p>{children}</p>;
        case 'run-status': return <span className="run-state-label">{children}</span>;
        case 'run-detail': return <code className="run-detail" title={children}>{children}</code>;
        case 'run-scope': return <span className="run-cancel-scope">{children}</span>;
        case 'input-hint': return null;
        default: return <span>{children}</span>;
      }
    }
    case 'textarea': {
      const { label, value, maxLength, placeholder, readOnly, onChange, onSubmit } = node.props;
      return <textarea ref={desktop.textarea} id="prompt" value={value} maxLength={maxLength} rows={2}
        aria-label={label} readOnly={readOnly} placeholder={placeholder}
        onChange={event => onChange(event.currentTarget.value)}
        onKeyDown={event => {
          if (desktop.cancelEdit && event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            desktop.cancelEdit();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            onSubmit();
          }
        }} onPaste={desktop.onPaste} />;
    }
    default:
      return null;
  }
}

export function DesktopConversation({ tree, ...desktop }: DesktopFields & { tree: UiNode }) {
  return renderNode(tree, desktop);
}
