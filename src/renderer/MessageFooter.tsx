import { useEffect, useState } from 'react';
import type { ButtonProps } from '../ui/jsx-runtime';
import { Icon } from './Icons';

export function MessageFooter({ timestamp: value, assistant, toolOnly, actions }: {
  timestamp?: number;
  assistant: boolean;
  toolOnly: boolean;
  actions: ButtonProps[];
}) {
  const [copy, setCopy] = useState<'ready' | 'copying' | 'copied' | 'error'>('ready');
  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = window.setTimeout(() => setCopy('ready'), 1_500);
    return () => window.clearTimeout(timer);
  }, [copy]);
  const date = value === undefined ? undefined : new Date(value);
  const timestamp = date && Number.isFinite(date.getTime())
    ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}` : undefined;
  const time = timestamp && <time className="message-time" dateTime={date!.toISOString()}>{timestamp}</time>;
  const copiedLabel = toolOnly ? 'Output copied' : 'Message copied';

  return <footer className="message-footer">
    {assistant && time}
    {actions.map(action => action.chatAction === 'copy' ?
      <button key="copy" type="button" className="icon-button message-copy" disabled={action.disabled || copy === 'copying'}
        aria-label={copy === 'copied' ? copiedLabel : action.label}
        title={action.disabled ? 'No text to copy' : copy === 'copied' ? copiedLabel : action.label} onClick={async () => {
        setCopy('copying');
        try {
          await action.onPress();
          setCopy('copied');
        } catch {
          setCopy('error');
        }
        }}><Icon name={copy === 'copied' ? 'check' : 'copy'} width={14} height={14} /></button>
      : <button key="fork" type="button" className="icon-button message-fork"
        onClick={action.onPress} title="Start a new session from this message" aria-label={action.label}>
        <Icon name="fork" width={14} height={14} />
      </button>)}
    {!assistant && time}
    {copy === 'error' && <span className="message-copy-error" role="alert">Couldn’t copy. Try again.</span>}
  </footer>;
}
