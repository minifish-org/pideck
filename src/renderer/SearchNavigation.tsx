import { useEffect } from 'react';
import type { FileLocation, MessageHit } from '../shared/api';
import { Icon } from './Icons';
import type { FinderState } from './WorkspaceSearch';

export type SearchTarget = FileLocation | Pick<MessageHit, 'messageId' | 'entryId'>;
export type SearchPosition = { search: FinderState; targets: SearchTarget[]; index: number };

export function targetKey(item: SearchTarget) {
  return 'messageId' in item ? item.messageId : [item.path, item.line, item.endLine].join('\n');
}

export function SearchNavigation({ position, onStep, onReturn, onClose }: {
  position: SearchPosition; onStep: (index: number) => void; onReturn: () => void; onClose: () => void;
}) {
  const { search, index, targets } = position;
  const count = targets.length;
  const mac = window.pideck.platform === 'darwin';
  const step = (direction: number) => onStep((index + direction + count) % count);

  useEffect(() => {
    const next = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || document.querySelector('dialog[open]')
          || event.target instanceof Element && event.target.closest('.xterm, [popover]:popover-open')) return;
      if (count > 1 && ((mac ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === 'g' || event.key === 'F3')) {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener('keydown', next);
    return () => window.removeEventListener('keydown', next);
  });

  return <nav className="search-navigation" aria-label="Matches">
    <button type="button" className="search-return" onClick={onReturn} title="Back to results" aria-label="Back to results">
      <Icon name="search" width={14} height={14} /><span>{search.query || 'Recent prompts'}</span>
    </button>
    <span role="status">{index + 1} / {count}</span>
    {count > 1 && <>
      <button type="button" className="icon-button" aria-label="Previous match"
        title={mac ? 'Previous match (⌘⇧G)' : 'Previous match (Ctrl+Shift+G)'} onClick={() => step(-1)}>
        <Icon name="arrowUp" width={15} height={15} /></button>
      <button type="button" className="icon-button" aria-label="Next match"
        title={mac ? 'Next match (⌘G)' : 'Next match (Ctrl+G)'} onClick={() => step(1)}>
        <Icon name="arrowDown" width={15} height={15} /></button>
    </>}
    <button type="button" className="icon-button" title="Dismiss matches" aria-label="Dismiss matches" onClick={onClose}>
      <Icon name="close" width={15} height={15} /></button>
  </nav>;
}
