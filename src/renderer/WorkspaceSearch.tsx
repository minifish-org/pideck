import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AtSign, CaseSensitive, CornerDownLeft, ListFilter } from 'lucide-react';
import type { FileHit, FileLocation, MessageHit, Project, SearchMode, SearchQuery, SearchResults, Session } from '../shared/api';
import { fileQuery, fileReference, literalPattern } from '../shared/file-location';
import { readableError } from './conversation';
import { Icon } from './Icons';
import { targetKey, type SearchPosition } from './SearchNavigation';
import './workspace-search.css';

export type FinderState = {
  mode: SearchMode;
  query: string;
  matchCase: boolean;
  pathFilter: string;
  changedOnly: boolean;
  active?: string;
};

export const emptyFinder: FinderState = { mode: 'files', query: '', pathFilter: '', matchCase: false, changedOnly: false };

const modes = [
  { mode: 'files', label: 'Files', icon: 'file', placeholder: 'File name or path, optionally :line or :start-end' },
  { mode: 'code', label: 'Code', icon: 'code', placeholder: 'Find text in project files' },
  { mode: 'chat', label: 'Conversation', icon: 'chat', placeholder: 'Find a prompt or reply in this session' },
] as const;

type SearchOptions = Pick<FinderState, 'mode'> & Partial<FinderState> & { sessionId?: string };

export function useWorkspaceSearch(projectId: string,
  { mode, query, matchCase = false, pathFilter = '', changedOnly = false, sessionId }: SearchOptions) {
  const [attempt, retry] = useState(0);
  const [reply, setReply] = useState<{ key: string; result?: SearchResults; error?: string }>();
  const enabled = query !== undefined && (mode !== 'chat' || Boolean(sessionId)) && (mode !== 'code' || Boolean(query.trim()));
  const key = JSON.stringify([projectId, mode, query, matchCase, pathFilter, changedOnly, sessionId, attempt]);
  useEffect(() => {
    if (!enabled || query === undefined) {
      setReply(undefined);
      return;
    }
    const request = { projectId, requestId: crypto.randomUUID() };
    const input: SearchQuery = mode === 'chat' ? { mode, query, matchCase, sessionId: sessionId! }
      : mode === 'code' ? { mode, query, matchCase, pathFilter, changedOnly } : { mode, query, matchCase, changedOnly };
    let active = true;
    let pending = false;
    const timer = window.setTimeout(() => {
      pending = true;
      void window.pideck.invoke('search:query', { ...input, ...request }).then(
        result => { if (active) setReply({ key, result }); },
        cause => { if (active) setReply({ key, error: readableError(cause) }); },
      ).finally(() => { pending = false; });
    }, mode === 'files' ? 55 : 180);
    const unsubscribe = window.pideck.onEvent(event => {
      if (event.type === 'host:restart' || event.type === 'host:resume') retry(value => value + 1);
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      unsubscribe();
      if (pending) void window.pideck.invoke('search:cancel', request).catch(() => {});
    };
  }, [enabled, key, projectId, mode, query, matchCase, pathFilter, changedOnly, sessionId]);
  const current = enabled && key === reply?.key ? reply : undefined;
  return { result: current?.result, error: current?.error, loading: Boolean(enabled && !current), retry: () => retry(value => value + 1) };
}

function Highlight({ text, query, matchCase }: { text: string; query: string; matchCase: boolean }) {
  const hit = query && literalPattern(query, matchCase).exec(text);
  if (!hit) return text;
  return <>{text.slice(0, hit.index)}<mark>{hit[0]}</mark>{text.slice(hit.index + hit[0].length)}</>;
}

export function FileResult({ hit, query, matchCase = false }: { hit: FileHit; query: string; matchCase?: boolean }) {
  const slash = hit.path.lastIndexOf('/');
  const name = hit.path.slice(slash + 1);
  const folder = hit.path.slice(0, Math.max(slash, 0));
  const needle = hit.excerpt === undefined ? fileQuery(query).path.split('/').pop()! : '';
  return <>
    <Icon name={hit.excerpt === undefined ? 'file' : 'code'} />
    <div className="finder-body">
      <div className="finder-label">
        <strong><Highlight text={name} query={needle} matchCase={false} /></strong>
        {hit.line && <span className="finder-line">L{hit.line}{hit.endLine && '–' + hit.endLine}</span>}
        {folder && <span className="finder-folder">{folder}</span>}
      </div>
      {hit.excerpt !== undefined && <code><Highlight text={hit.excerpt} query={query} matchCase={matchCase} /></code>}
    </div>
  </>;
}

function MessageResult({ hit, query, matchCase }: { hit: MessageHit; query: string; matchCase: boolean }) {
  return <>
    <Icon name={hit.role === 'user' ? 'edit' : 'mark'} />
    <div className="finder-body">
      <div className="finder-label"><strong>{hit.role === 'user' ? 'You' : 'Pideck'}</strong>
        <span className="finder-folder">{new Date(hit.timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
      </div>
      <span><Highlight text={hit.excerpt} query={query} matchCase={matchCase} /></span>
    </div>
  </>;
}

function locationOf({ path, line, endLine }: FileHit): FileLocation {
  return { path, line, endLine };
}

export function WorkspaceSearch({ project, session, initial, onChoose, onInsert, onClose }: {
  project: Project; session?: Session; initial: FinderState;
  onChoose: (position: SearchPosition) => void;
  onInsert: (locations: FileLocation[], search: FinderState) => void;
  onClose: () => void;
}) {
  const [state, setState] = useState(initial);
  const [selected, setSelected] = useState<FileLocation[]>([]);
  const selection = useRef<HTMLDivElement>(null);
  const selectedKeys = new Set(selected.map(targetKey));
  const { mode, query, pathFilter, matchCase, changedOnly } = state;
  const [filterOpen, setFilterOpen] = useState(Boolean(pathFilter));
  const input = useRef<HTMLInputElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closePanel = useRef<() => void>(() => {});
  const list = useRef<HTMLUListElement>(null);
  const current = modes.find(item => item.mode === mode)!;
  const { result, error, loading, retry } = useWorkspaceSearch(project.id, { ...state, sessionId: session?.id });
  const items = result?.items ?? [];
  const index = Math.max(0, items.findIndex(item => targetKey(item) === state.active));
  const active = items[index];
  const file = active && 'path' in active ? active : undefined;
  const picked = file && selectedKeys.has(targetKey(file));
  const unit = mode === 'files' ? 'file' : mode === 'code' ? 'line' : query ? 'message' : 'recent prompt';
  const modifier = window.pideck.platform === 'darwin' ? '⌘' : 'Ctrl+';

  useLayoutEffect(() => {
    const panel = dialog.current!;
    const opener = document.activeElement;
    // Closing a native dialog may reset the selection as focus returns to
    // a textarea. Restore it before inserting anything into the draft.
    const caret = opener instanceof HTMLTextAreaElement ? [opener.selectionStart, opener.selectionEnd] as const : undefined;
    closePanel.current = () => {
      if (!panel.open) return;
      panel.close();
      if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) opener.focus();
      if (caret && opener instanceof HTMLTextAreaElement && opener.isConnected) opener.setSelectionRange(...caret);
    };
    panel.showModal();
    input.current?.focus();
    input.current?.select();
    return closePanel.current;
  }, []);
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  useLayoutEffect(() => {
    const bar = selection.current;
    if (bar) bar.scrollLeft = bar.scrollWidth;
  }, [selected.length, mode]);

  function update(change: Partial<FinderState>) {
    setState(previous => ({ ...previous, active: undefined, ...change }));
  }
  function toggle(item: FileLocation) {
    const key = targetKey(item);
    setSelected(current => current.some(entry => targetKey(entry) === key)
      ? current.filter(entry => targetKey(entry) !== key) : [...current, locationOf(item)]);
    input.current?.focus();
  }
  function insert(item?: FileHit) {
    const locations = selected.length ? selected : item ? [locationOf(item)] : [];
    if (!locations.length) return;
    closePanel.current();
    onInsert(locations, { ...state, active: item && targetKey(item) });
  }
  function choose(item: FileHit | MessageHit) {
    closePanel.current();
    // Result excerpts stay in the dialog. Only keep locations to step through.
    const targets = items.map(hit => 'messageId' in hit ? { entryId: hit.entryId, messageId: hit.messageId } : locationOf(hit));
    onChoose({ index: items.indexOf(item), targets, search: { ...state, active: targetKey(item) } });
  }

  return <dialog className="workspace-finder" aria-label="Find in workspace" ref={dialog}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.target === event.currentTarget && (event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom)) onClose();
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
      if (!(event.target instanceof HTMLInputElement)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (event.repeat) return;
        if (mode !== 'chat' && (event.metaKey || event.ctrlKey)) insert(file);
        else if (file && event.shiftKey) toggle(file);
        else if (active) choose(active);
      } else if (items.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        update({ active: targetKey(items[(index + offset + items.length) % items.length]!) });
      }
    }}>
    <div className="finder-nav">
      <div role="group" aria-label="Search in">
        {modes.map(tab => <button type="button" key={tab.mode} aria-pressed={mode === tab.mode} onClick={() => {
          update({ mode: tab.mode });
          input.current?.focus();
          input.current?.select();
        }}><Icon name={tab.icon} width={14} height={14} />{tab.label}</button>)}
      </div>
      <span title={mode === 'chat' ? session?.title : project.directory}>{mode === 'chat' ? session?.title : project.name}</span>
      <button type="button" className="icon-button" aria-label="Close workspace search" title="Close (Esc)" onClick={onClose}><Icon name="close" /></button>
    </div>
    <div className="finder-input">
      <Icon name="search" />
      <input ref={input} role="combobox" type="text" aria-label={current.label} autoComplete="off" spellCheck={false}
        aria-expanded="true" aria-controls="finder-results" aria-autocomplete="list"
        aria-activedescendant={active ? 'finder-item-' + index : undefined} maxLength={240}
        placeholder={current.placeholder} value={query} onChange={event => update({ query: event.target.value })} />
      {mode !== 'chat' && <button className="finder-changes" type="button" aria-label="Changed files only"
        title="Search only files with current Git changes" aria-pressed={changedOnly}
        onClick={() => { update({ changedOnly: !changedOnly }); input.current?.focus(); }}>
        <Icon name="diff" width={14} height={14} /><span>Changes</span></button>}
      {mode !== 'files' && <button className="icon-button" type="button" aria-label="Match case" title="Match case"
        aria-pressed={matchCase} onClick={() => { update({ matchCase: !matchCase }); input.current?.focus(); }}><CaseSensitive size={18} /></button>}
      {mode === 'code' && <button className="icon-button" type="button" aria-label="Filter by path" title="Filter by path"
        aria-pressed={filterOpen} onClick={() => {
          setFilterOpen(!filterOpen);
          if (filterOpen) { update({ pathFilter: '' }); input.current?.focus(); }
          else requestAnimationFrame(() => filter.current?.focus());
        }}><ListFilter size={16} /></button>}
    </div>
    {mode === 'code' && filterOpen && <div className="finder-input finder-filter"><Icon name="folder" />
      <input ref={filter} type="text" aria-label="Path contains" placeholder="Path contains… e.g. src/ or .tsx"
        value={pathFilter} maxLength={240} spellCheck={false} onChange={event => update({ pathFilter: event.target.value })} />
    </div>}
    <ul role="listbox" className="finder-results" id="finder-results" ref={list} aria-label="Search results" aria-busy={loading}>
      {items.map((item, i) => <li role="option" key={targetKey(item)} id={'finder-item-' + i} aria-selected={i === index}
        title={'path' in item ? item.path : item.excerpt}
        onPointerMove={() => { if (index !== i) update({ active: targetKey(item) }); }}
        onMouseDown={event => event.preventDefault()} onClick={event => {
          if ('path' in item && event.shiftKey) toggle(item);
          else if ('path' in item && (event.metaKey || event.ctrlKey)) insert(item);
          else choose(item);
        }}>
        {'path' in item ? <FileResult hit={item} query={query} matchCase={matchCase} /> : <MessageResult hit={item} query={query} matchCase={matchCase} />}
        {selectedKeys.has(targetKey(item)) ? <Icon name="check" className="finder-picked" width={15} height={15} />
          : <CornerDownLeft size={14} aria-hidden="true" />}
      </li>)}
    </ul>
    {!items.length && <div className="finder-empty" role={error ? 'alert' : 'status'}>
      {error ? <>{error} <button type="button" className="inline-action" onClick={retry}>Retry</button></>
        : loading ? 'Searching…' : mode === 'code' && !query.trim() ? 'Enter text to search project files.'
        : mode === 'chat' && !session ? 'Start a session to search its messages.'
        : result?.limited ? (mode === 'chat' ? 'No matches in recent history.' : 'Search limit reached. Try a more specific path.')
        : mode === 'chat' && !query ? 'No saved prompts yet.'
        : mode !== 'chat' && changedOnly ? 'No matches in changed files.' : 'No matches found.'}
    </div>}
    {mode !== 'chat' && selected.length > 0 && <div className="finder-selection" ref={selection} role="group" aria-label="Selected references">
      {selected.map(entry => {
        const reference = fileReference(entry);
        return <button key={targetKey(entry)} type="button" title={reference} aria-label={'Remove ' + reference} onClick={() => toggle(entry)}>
          <span>{reference}</span><Icon name="close" width={12} height={12} /></button>;
      })}
    </div>}
    <footer className="finder-footer">
      <span role="status" title={result?.skipped ? 'Skipped files can include missing, unreadable, linked, binary or oversized files.' : undefined}>
        {result && <>{items.length} {unit}{items.length === 1 ? '' : 's'}
        {result.limited && ' · Partial results'}{Boolean(result.skipped) && ' · ' + result.skipped + ' skipped'}</>}</span>
      {file && <button type="button" aria-pressed={Boolean(picked)} onClick={() => toggle(file)}
        title="Select or remove a reference (Shift+Enter)" aria-label="Select for prompt">
        <Icon name={picked ? 'check' : 'plus'} width={14} height={14} /><span>{picked ? 'Selected' : 'Select'}</span> <kbd>⇧↵</kbd></button>}
      {mode !== 'chat' && (file || selected.length > 0) && <button type="button" onClick={() => insert(file)} title="Insert path references only">
        <AtSign size={13} />{selected.length ? 'Add ' + selected.length + ' to prompt' : 'Add to prompt'} <kbd>{modifier}↵</kbd></button>}
      <button type="button" disabled={!active} onClick={() => active && choose(active)}>{mode === 'chat' ? 'Jump' : 'Open'} <kbd>↵</kbd></button>
    </footer>
  </dialog>;
}
