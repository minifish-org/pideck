import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { FileLocation } from '../shared/api';
import { FileResult, useWorkspaceSearch } from './WorkspaceSearch';
import { insertAt, mentionAt } from './file-mentions';

export function useFileMentions(projectId: string, textarea: RefObject<HTMLTextAreaElement | null>, value: string,
  readOnly: boolean, onChange: (text: string) => void, onError: (message: string) => void) {
  const [token, setToken] = useState<ReturnType<typeof mentionAt>>();
  const [activeIndex, setActiveIndex] = useState(0);
  const [position, setPosition] = useState<{ top?: number; bottom?: number; maxHeight: number }>();
  const popup = useRef<HTMLDivElement>(null);
  const caret = useRef<number | undefined>(undefined);
  const current = !readOnly && token && value.slice(token.start, token.end) === '@' + token.query ? token : undefined;
  const { result, loading, error } = useWorkspaceSearch(projectId, { mode: 'files', query: current?.query });
  const items = result?.items.filter(item => 'path' in item).slice(0, 12) ?? [];
  const index = Math.min(activeIndex, Math.max(0, items.length - 1));
  const active = items[index];

  useLayoutEffect(() => {
    if (caret.current !== undefined) {
      textarea.current?.setSelectionRange(caret.current, caret.current);
      caret.current = undefined;
    }
  });

  useLayoutEffect(() => {
    const field = textarea.current;
    if (!field || !current) return;
    const place = () => {
      const bounds = field.getBoundingClientRect();
      const above = bounds.top - 16;
      const below = window.innerHeight - bounds.bottom - 16;
      setPosition(above >= below ? { bottom: window.innerHeight - bounds.top + 8, maxHeight: Math.min(300, above) }
        : { top: bounds.bottom + 8, maxHeight: Math.min(300, below) });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(field);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [current, textarea]);

  useLayoutEffect(() => {
    popup.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function detect(field: HTMLTextAreaElement) {
    setToken(mentionAt(field.value, field.selectionStart, field.selectionEnd));
    setActiveIndex(0);
  }
  function insert(locations?: FileLocation[], replace = false) {
    const field = textarea.current;
    if (!field || field.readOnly) {
      onError('Wait for the queued message to finish loading or saving.');
      return;
    }
    // Explicit Add actions preserve selected draft text. Autocomplete is
    // the only action that replaces text, and replaces just its own token.
    const range = replace && current ? current : { start: field.selectionEnd, end: field.selectionEnd };
    const next = insertAt(value, range.start, range.end, locations);
    if (!next) {
      onError('Shorten the message before adding a file reference.');
      return;
    }
    // A native text edit participates in Electron's Undo/Redo stack and
    // fires the textarea's ordinary input handler. An overlay can leave the
    // composer inert until the next render, so never edit another control.
    field.focus({ preventScroll: true });
    if (document.activeElement === field && field.value === value) {
      field.setSelectionRange(range.start, range.end);
      const insertion = next.text.slice(range.start, next.text.length - (value.length - range.end));
      document.execCommand('insertText', false, insertion);
    }
    if (field.value !== next.text) onChange(next.text);
    caret.current = next.caret;
    setToken(locations ? undefined : mentionAt(next.text, next.caret, next.caret));
    setActiveIndex(0);
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!current || event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (event.currentTarget.selectionStart !== current.end || event.currentTarget.selectionEnd !== current.end) {
      setToken(undefined);
      return false;
    }
    if (event.key === 'Escape') setToken(undefined);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (items.length) setActiveIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
    } else if ((event.key === 'Tab' && active || event.key === 'Enter') && !event.shiftKey) {
      if (active && !event.repeat) insert([active], true);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  const panel = current && <div className="mention-popup" ref={popup} style={position} onMouseDown={event => event.preventDefault()}>
    <div className="mention-heading"><span>Project files</span><span>Insert path only</span></div>
    <ul className="finder-results" id="mention-results" role="listbox" aria-label="File suggestions">
      {items.map((hit, i) => <li key={hit.path} role="option" id={'mention-' + i} aria-selected={i === index}
        onPointerMove={() => setActiveIndex(i)} onClick={() => insert([hit], true)}>
        <FileResult hit={hit} query={current.query} />
      </li>)}
    </ul>
    {!active && <div className="mention-empty" role="status">{loading ? 'Finding files…' : error ?? 'No matching files. Esc to dismiss.'}</div>}
  </div>;

  return { panel, insert, keyDown, detect, dismiss: () => setToken(undefined),
    attributes: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': current ? 'mention-results' : undefined,
      'aria-activedescendant': active ? 'mention-' + index : undefined,
    } };
}
