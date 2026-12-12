import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { AtSign } from 'lucide-react';
import type { ChatGap, ChatView, Commands, FileLocation, ImageInput, MessageHit, ModelOption, Project, SearchMode, Session, SessionActivity, Thinking } from '../shared/api';
import { useFileMentions } from './FileMentions';
import type { FinderState } from './WorkspaceSearch';
import { literalPattern } from '../shared/file-location';
import { Icon } from './Icons';
import { ImageBlock } from './ChatImage';
import { Message, type ReviewSelection } from './ChatMessage';
import { readableError, useConversation } from './conversation';
import { ModelPicker } from './ModelPicker';
import { conversationHasContent, modelKey, transcriptItems } from '../ui/chat';
import {
  acknowledgeDraft, beginQueueEdit, cancelRun, chooseDraftModel, claimQueueEdit, composerState, continueRun, editDraftText, finishQueueEdit,
  runPresentation, sendDraft,
} from '../ui/chat-actions';
import type { RunControlState, RunControlTracker } from '../ui/chat-actions';
import { draftTextLimit, newSessionDraft, retainQueueEditText } from '../ui/draft';
import type { Attachment, Draft } from '../ui/draft';
import { appendDraftImages, canAddDraftImages, discardDraftImages, draftImagesBusy, removeDraftImage, restoreDraftImages } from '../ui/draft-attachments';
import { QueuedMessages } from './QueuedMessages';
import { RunClock } from './RunClock';
import { useReadSessionActivity } from './session-activity';
import type { ReadingPosition } from './preferences';
import { flushDraftWrite, hydrateDraftImages, persistDraftImages, trackDraftAttachment } from './preferences';
import { readProjectThinking, saveProjectThinking } from './thinking-preference';
import './chat.css';

const thinkingLabels: Record<Thinking, string> = {
  off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum',
};

export function EmptyScene({ icon, title, children }: {
  icon: 'mark' | 'folderPlus' | 'chat';
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-scene">
      <section className="empty-card">
        <div className="hero-mark"><Icon name={icon} /></div>
        <h1>{title}</h1>
        {children}
      </section>
    </div>
  );
}

async function readAttachment(file: File): Promise<Attachment> {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
    throw new Error('Choose a PNG, JPEG, WebP, or GIF image.');
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.onload = () => {
      const data = String(reader.result).split(',')[1];
      if (!data) reject(new Error('The image is empty.'));
      else resolve({ data, mimeType: file.type as ImageInput['mimeType'], name: file.name });
    };
    reader.readAsDataURL(file);
  });
}

type HistoryAnchor = { id?: string; top: number; view: ChatView; gap?: ChatGap };

function visibleReadingPosition(element: HTMLElement): ReadingPosition | undefined {
  const edge = element.getBoundingClientRect().top;
  const entries = element.querySelectorAll<HTMLElement>('[data-reading-entry]');
  let start = 0;
  let end = entries.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (entries[middle]!.getBoundingClientRect().bottom <= edge) start = middle + 1;
    else end = middle;
  }
  const entry = entries[start];
  const messageId = entry?.dataset.messageId;
  const entryId = Number(entry?.dataset.readingEntry);
  if (entry && messageId && Number.isSafeInteger(entryId) && entryId > 0) {
    const top = entry.getBoundingClientRect().top;
    if (top < edge + element.clientHeight) return { messageId, entryId, offset: Math.round(top - edge) };
  }
}

function sameGap(left: ChatGap, right: ChatGap) {
  return left.after === right.after && left.upTo === right.upTo;
}

type JumpTarget = Pick<MessageHit, 'entryId' | 'messageId'>;
export type ChatHandle = { insertReferences: (locations: FileLocation[]) => void; reveal: (hit: JumpTarget) => void };

// Highlight rendered text without rewriting Markdown, changing copied text
// or expanding tool cards. A match in Markdown syntax still opens the message.
function highlightMatch(entry: HTMLElement, search?: FinderState) {
  CSS.highlights.delete('conversation-match');
  if (!search?.query) return;
  const pattern = literalPattern(search.query, search.matchCase);
  const walker = document.createTreeWalker(entry.querySelector('.message-content')!, NodeFilter.SHOW_TEXT);
  // A single prompt can span text nodes, file references and inline markup.
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('.tool-card, .thinking, button:not(.message-reference)')) continue;
    nodes.push(node as Text);
  }
  const match = pattern.exec(nodes.map(node => node.data).join(''));
  if (!match) return;
  const range = new Range();
  const end = match.index + match[0].length;
  let offset = 0;
  for (const node of nodes) {
    const next = offset + node.length;
    if (offset <= match.index && match.index < next) range.setStart(node, match.index - offset);
    if (end <= next) {
      range.setEnd(node, end - offset);
      break;
    }
    offset = next;
  }
  const bounds = range.getBoundingClientRect();
  if (!bounds.height) return;
  CSS.highlights.set('conversation-match', new Highlight(range));
  return bounds;
}

export function Chat({ ref, onFind, search, searchNavigation, project, session, activityReceipt, models, modelsReady, modelsError, savedConnectionsPending, defaultModel, draft, updateDraft,
  readingPosition, onReadingPosition, onModelChosen, onSettings, onRetryModels, onLoadSavedModels, onReview, onWorkspaceChange, onSent, onStarted, onFork }: {
  ref: Ref<ChatHandle>;
  onFind: (mode: SearchMode) => void;
  search?: FinderState;
  searchNavigation: ReactNode;
  project: Project;
  session?: Session;
  activityReceipt?: SessionActivity;
  models: ModelOption[];
  modelsReady: boolean;
  modelsError?: string;
  savedConnectionsPending: boolean;
  defaultModel?: string;
  draft: Draft;
  updateDraft: (update: (draft: Draft) => Draft) => void;
  readingPosition?: ReadingPosition;
  onReadingPosition: (position: ReadingPosition | undefined) => void;
  onModelChosen: (key: string) => void;
  onSettings: (provider?: string, trigger?: HTMLButtonElement) => void;
  onRetryModels: () => void;
  onLoadSavedModels: () => Promise<ModelOption[]>;
  onReview: (selection: ReviewSelection) => void;
  onWorkspaceChange: () => void;
  onSent: () => void;
  onStarted: (session: Session) => void;
  onFork: (entryId: number) => Promise<void>;
}) {
  const selection = useMemo(() => session ? { projectId: project.id, sessionId: session.id } : undefined, [project.id, session?.id]);
  const currentPosition = useRef(readingPosition);
  const lastWatch = useRef<string | undefined>(undefined);
  const { view, watchId, connected: watchConnected, error: connectionError, retry, loadEarlier } =
    useConversation({ projectId: project.id, sessionId: session?.id }, currentPosition);
  const connected = !session || watchConnected;
  const [runControl, setRunControl] = useState<RunControlState>({ stopping: false, continuing: false });
  const { stopping, continuing, error: runControlError } = runControl;
  const runTracker = useRef<RunControlTracker>({});
  const updateRunControl = (patch: Partial<RunControlState>) => setRunControl(current => ({ ...current, ...patch }));
  const [jumpVisible, setJumpVisible] = useState(false);
  const [readingHistory, setReadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string>();
  const [forking, setForking] = useState(false);
  const [queueSaving, setQueueSaving] = useState(false);
  // Queue images remain in Durable, not the persisted ordinary draft. Reload
  // them with the edit lease on session switches, reopening and watch recovery.
  const [queueContent, setQueueContent] = useState<Commands['chat:queue-edit-start'][1]>();
  const queueReady = queueContent?.token;
  const [queueRetry, setQueueRetry] = useState(0);
  const queueClaim = useRef<string | undefined>(undefined);
  const [toolDisclosure, setToolDisclosure] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const setToolExpanded = useCallback((id: string, expanded: boolean) => {
    setToolDisclosure(current => new Map(current).set(id, expanded));
  }, []);
  const form = useRef<HTMLFormElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const runStateElement = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const modelPickerId = useId();
  const pinned = useRef(!readingPosition);
  const historyAnchor = useRef<HistoryAnchor | undefined>(undefined);
  const toolStates = useRef<Map<string, string> | undefined>(undefined);
  const geometry = useRef<{ height: number; viewport: number } | undefined>(undefined);
  useReadSessionActivity(watchConnected ? activityReceipt : undefined, view, scroll, runStateElement);
  const { text, attachments, queueEdit } = draft;

  const hasMessages = conversationHasContent(view);
  const composer = composerState({
    draft, view, models, connected, selection, defaultModel, savedConnectionsPending,
    readProjectThinking: () => readProjectThinking(project.id), stopping, continuing, queueSaving, queueReady,
  });
  const { busy, agentCompacting, activeKey, desiredModel, model, awaitingSavedModel, canAttach, thinking, canSend, canSaveQueue,
    canChooseModel, canCancelTool, canManageQueue, inputReadOnly, queueing } = composer;
  const desiredProvider = model?.provider ?? desiredModel?.split('/')[0];
  const providerName = model?.providerName ?? models.find(option => option.provider === desiredProvider)?.providerName ?? desiredProvider;
  const modelName = model?.name ?? (desiredModel ? desiredModel.slice(desiredModel.indexOf('/') + 1) : undefined);
  const catalogReady = modelsReady && !modelsError && !savedConnectionsPending;
  const setupRequired = !busy && catalogReady && !models.some((option) => option.configured);
  const startingSession = !session && draft.sending;
  const empty = connected && !hasMessages && !view?.error && !busy && !agentCompacting;

  useEffect(() => {
    if (runTracker.current.pending !== 'cancel' && (!connected || (!busy && !agentCompacting))) {
      setRunControl(current => current.stopping ? { ...current, stopping: false } : current);
    }
  }, [agentCompacting, busy, connected]);

  useEffect(() => {
    const retain = !busy && view?.canContinue && view.runOutcome?.taskId === runTracker.current.request?.failureTaskId;
    setRunControl(current => {
      const continuing = Boolean(retain && current.continuing);
      return continuing !== current.continuing || current.error !== undefined ? { ...current, continuing, error: undefined } : current;
    });
  }, [busy, view?.canContinue, view?.runOutcome?.taskId]);

  const cancelTool = useCallback(async (taskId: number) => {
    if (!session) return;
    await window.pideck.invoke('chat:task-cancel', { projectId: project.id, sessionId: session.id, taskId });
  }, [project.id, session?.id]);

  function update(patch: Partial<Draft>) {
    updateDraft((current) => ({ ...current, ...patch }));
  }

  const changeText = (value: string) => updateDraft(current => editDraftText(current, value, queueEdit?.id));
  const mentions = useFileMentions(project.id, textarea, queueEdit?.text ?? text, inputReadOnly, changeText,
    error => update({ error }));
  const [jump, setJump] = useState<JumpTarget>();
  const needsHistory = Boolean(jump && !view?.messages.some(message => message.id === jump.messageId));
  useImperativeHandle(ref, () => ({
    insertReferences: locations => mentions.insert(locations),
    reveal: hit => {
      setHistoryError(undefined);
      setJump(hit);
    },
  }));

  useEffect(() => {
    if (!jump || !needsHistory || !search || !selection || !watchId || !connected) return;
    let active = true;
    void window.pideck.invoke('chat:reveal', { ...selection, subscriptionId: watchId, entryId: jump.entryId }).catch(cause => {
      if (!active) return;
      setJump(undefined);
      update({ error: readableError(cause) });
    });
    return () => { active = false; };
  }, [jump, needsHistory, search, selection, watchId, connected]);

  useLayoutEffect(() => {
    if (!search) setJump(undefined);
    return () => { CSS.highlights.delete('conversation-match'); };
  }, [search]);

  useLayoutEffect(() => {
    if (queueEdit) textarea.current?.focus({ preventScroll: true });
  }, [queueEdit?.id]);

  useEffect(() => {
    if (!queueEdit || queueSaving || !watchConnected || !view || view.queued?.some(item => item.id === queueEdit.id)) return;
    updateDraft(retainQueueEditText);
  }, [queueEdit, queueSaving, updateDraft, view, watchConnected]);

  useEffect(() => {
    if (!queueEdit || !selection || !watchConnected) {
      setQueueContent(undefined);
      queueClaim.current = undefined;
      return;
    }
    const edit = queueEdit;
    const claim = `${watchId}/${edit.token}`;
    if (queueClaim.current === claim) return;
    let active = true;
    setQueueContent(undefined);
    void flushDraftWrite(selection.projectId, selection.sessionId).then(() => {
      if (active) return claimQueueEdit({
        api: window.pideck, selection, edit, updateDraft, isActive: () => active,
        onAcquired(content) {
          queueClaim.current = `${watchId}/${content.token}`;
          setQueueContent(content);
        },
      });
    }).catch(error => {
      if (active) updateDraft(draft => draft.queueEdit?.token === edit.token
        ? { ...draft, error: readableError(error) } : draft);
    });
    return () => { active = false; };
  }, [queueEdit?.id, queueEdit?.token, queueRetry, selection, updateDraft, watchConnected, watchId]);

  function editQueuedMessage(id: number) {
    queueClaim.current = undefined;
    setQueueContent(undefined);
    // App starts persisting this intent before the lease effect runs. Wait for
    // the host acknowledgement so reopening can reclaim the exact reservation.
    updateDraft(current => beginQueueEdit(current, id));
  }

  const finishEdit = (save: boolean) => finishQueueEdit({
    api: window.pideck, selection, edit: queueEdit, save, canSave: canSaveQueue, ready: queueReady, saving: queueSaving,
    updateDraft, setSaving: setQueueSaving, onSettled: () => textarea.current?.focus({ preventScroll: true }),
  });

  function jumpToLatest() {
    const element = scroll.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    pinned.current = true;
    currentPosition.current = undefined;
    onReadingPosition(undefined);
    setJumpVisible(false);
  }

  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    if (watchId && lastWatch.current !== watchId) {
      lastWatch.current = watchId;
      const saved = currentPosition.current;
      if (saved) {
        const entry = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(saved.messageId)}"]`);
        if (entry) {
          const bounds = entry.getBoundingClientRect();
          const offset = Math.max(saved.offset, 1 - bounds.height);
          element.scrollTop += bounds.top - element.getBoundingClientRect().top - offset;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
          setJumpVisible(!pinned.current);
          return;
        }
        currentPosition.current = undefined;
        onReadingPosition(undefined);
        pinned.current = true;
      }
    }
    const anchor = historyAnchor.current;
    if (anchor && view && view !== anchor.view) {
      const gap = anchor.gap;
      const changed = gap ? !view.gaps?.some((item) => sameGap(item, gap))
        : view.messages[0]?.id !== anchor.view.messages[0]?.id || !view.hasEarlier;
      if (changed) {
        historyAnchor.current = undefined;
        const entry = anchor.id && element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`);
        if (entry) element.scrollTop += entry.getBoundingClientRect().top - anchor.top;
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        setJumpVisible(!pinned.current);
        return;
      }
    }
    if (!readingHistory && anchor && view === anchor.view) historyAnchor.current = undefined;
    if (pinned.current) element.scrollTop = element.scrollHeight;
  }, [onReadingPosition, readingHistory, view, watchId]);

  useLayoutEffect(() => {
    const element = scroll.current;
    if (!jump || !element) return;
    const entry = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(jump.messageId)}"]`);
    if (!entry) return;
    historyAnchor.current = undefined;
    pinned.current = false;
    const match = highlightMatch(entry, search);
    const bounds = entry.getBoundingClientRect();
    const top = match && bounds.height > element.clientHeight - 40 ? match.top - element.clientHeight / 3 : bounds.top - 20;
    element.scrollTop += top - element.getBoundingClientRect().top;
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    setJumpVisible(!pinned.current);
    currentPosition.current = pinned.current ? undefined : visibleReadingPosition(element);
    onReadingPosition(currentPosition.current);
    entry.tabIndex = -1;
    if (!document.activeElement?.closest('.search-navigation')) entry.focus({ preventScroll: true });
    if (!match && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      entry.animate([{ backgroundColor: 'var(--bgColor-accent-muted)' }, { backgroundColor: 'transparent' }], { duration: 1800 });
    }
    setJump(undefined);
  }, [jump, onReadingPosition, search, view]);

  useLayoutEffect(() => {
    if (!scroll.current || !thread.current) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current && !historyAnchor.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    });
    observer.observe(thread.current);
    observer.observe(scroll.current);
    return () => observer.disconnect();
  }, [hasMessages]);

  useEffect(() => {
    if (draft.attempt || draft.pendingRequestId) {
      updateDraft(current => acknowledgeDraft(current, draft, view));
    }
  }, [draft.attempt, draft.pendingRequestId, updateDraft, view]);

  useEffect(() => {
    if (!view || !connected) return;
    const last = toolStates.current;
    const next = new Map(view.messages.flatMap(({ blocks }) => blocks.flatMap((block) =>
      block.type === 'tool' && ['edit', 'write', 'bash'].includes(block.name)
        ? [[block.id, block.status] as const] : [],
    )));
    if (last && [...next].some(([id, status]) => (status === 'done' || status === 'error') && last.get(id) !== status)) onWorkspaceChange();
    toolStates.current = next;
  }, [connected, onWorkspaceChange, view]);

  const send = () => sendDraft({
    api: window.pideck, projectId: project.id, selection, draft, composer, updateDraft, loadSavedModels: onLoadSavedModels,
    isActive: () => Boolean(form.current), onPending: () => {
      textarea.current?.focus({ preventScroll: true });
      return flushDraftWrite(project.id, session?.id ?? newSessionDraft);
    },
    onSent: () => { jumpToLatest(); onSent(); }, onStarted,
  });
  const cancel = () => cancelRun({ api: window.pideck, selection, control: runTracker.current, update: updateRunControl });
  const resume = () => continueRun({
    api: window.pideck, selection, view, composer, control: runTracker.current, update: updateRunControl,
    loadSavedModels: onLoadSavedModels, onAccepted: jumpToLatest,
  });

  const attachmentDraftId = session?.id ?? newSessionDraft;
  const attachmentTarget = {
    updateDraft,
    persist: async (images: Attachment[]) => images.length ? persistDraftImages(project.id, attachmentDraftId, images) : undefined,
  };
  const addFiles = (files: File[]) => trackDraftAttachment(appendDraftImages(attachmentTarget, files.map(file => ({
    encodedSize: Math.ceil(file.size / 3) * 4,
    read: () => readAttachment(file),
  }))));
  const composerImages = queueEdit ? (queueContent?.token === queueEdit.token ? queueContent.images : []) : attachments;
  const imagesBusy = draftImagesBusy(draft);

  function retryImages() {
    void restoreDraftImages(updateDraft, async () => {
      const restored = await hydrateDraftImages({ [project.id]: { [attachmentDraftId]: draft } }, window.pideck);
      return restored[project.id][attachmentDraftId].attachments;
    });
  }

  async function showEarlier(gap?: ChatGap) {
    const element = scroll.current;
    if (!element || !view || readingHistory) return;
    const edge = element.getBoundingClientRect().top;
    const visible = [...element.querySelectorAll<HTMLElement>('[data-message-id]')]
      .find((entry) => entry.getBoundingClientRect().bottom > edge);
    historyAnchor.current = { id: visible?.dataset.messageId, top: visible?.getBoundingClientRect().top ?? 0, view, gap };
    pinned.current = false;
    setReadingHistory(true);
    setHistoryError(undefined);
    try {
      await loadEarlier(gap);
    } catch (error) {
      historyAnchor.current = undefined;
      setHistoryError(readableError(error));
    } finally {
      setReadingHistory(false);
    }
  }

  const fork = useCallback(async (entryId: number) => {
    if (!connected || forking) return;
    setForking(true);
    try {
      await onFork(entryId);
    } catch (error) {
      updateDraft((current) => ({ ...current, error: readableError(error) }));
    } finally {
      setForking(false);
    }
  }, [connected, forking, onFork, updateDraft]);

  const { entries, trailingGaps } = transcriptItems(view);
  const renderGaps = (gaps: ChatGap[]) => gaps.map(gap =>
    <button key={`${gap.after}:${gap.upTo}`} className="button history-button" type="button"
      disabled={!connected || readingHistory} onClick={() => void showEarlier(gap)}>Load messages here</button>);
  const { runState, runStatus, runDetail, cancelScope, controlIsContinue, showRunControl, runControlEnabled, showRunClock } =
    runPresentation(view, runControl, connected, draft.sending, queueSaving);
  const unsupportedAttachment = attachments.length > 0 && model && !model.supportsImages;
  const showModelRecovery = !draft.sending && !draft.reading && !unsupportedAttachment && canChooseModel
    && catalogReady && !setupRequired && Boolean(desiredModel) && !model?.configured;
  const composerStatus = draft.sending ? awaitingSavedModel ? 'Loading saved models…' : 'Sending…'
    : draft.reading ? 'Attaching images…'
    : unsupportedAttachment ? 'Choose a model that accepts images.'
    : showModelRecovery ? 'Selected model unavailable' : undefined;
  const modelRecovery = showModelRecovery && (
    !model || models.some(option => option.provider === desiredProvider && option.configured)
      ? <button className="inline-action" type="button" popoverTarget={modelPickerId} popoverTargetAction="show">Choose another model</button>
      : <button className="inline-action" type="button" onClick={(event) => onSettings(desiredProvider, event.currentTarget)}>
          Connect {providerName ?? 'provider'}
        </button>
  );
  const displayedThinking = busy ? view?.thinking ?? (activeKey ? 'off' : undefined) : model?.configured ? thinking : undefined;
  const hasThinking = model?.thinking.some(level => level !== 'off') ?? (view?.thinking !== undefined && view.thinking !== 'off');
  const thinkingLabel = hasThinking && displayedThinking ? thinkingLabels[displayedThinking] : undefined;
  const modelLabel = <span className="model-summary">
    <span className="model-summary-name">{modelName ?? 'Choose a model'}</span>
    {thinkingLabel && <span className="model-summary-thinking">{thinkingLabel}</span>}
  </span>;
  const modelDescription = modelName
    ? [providerName, modelName, thinkingLabel && `Thinking ${thinkingLabel.toLowerCase()}`]
      .filter(Boolean).join(' · ')
    : 'Choose a model';

  const submitLabel = queueing ? 'Queue next' : 'Send';
  const thinkingOptions = model?.configured && model.thinking.length > 1 ? { level: thinking, labels: thinkingLabels } : undefined;

  return (
    <main className={`chat${empty ? ' chat--empty' : ''}`} aria-label="Conversation">
      {searchNavigation}
      {!connected && (
        <div className={`notice ${connectionError ? '' : 'notice--info'}`} role={connectionError ? 'alert' : 'status'}>
          <Icon name={connectionError ? 'alert' : 'chat'} />
          <span>{connectionError ?? (view ? 'Reconnecting to the session…' : 'Opening the session…')}</span>
          {connectionError && <button className="button" type="button" onClick={retry}>Reconnect</button>}
        </div>
      )}
      <div className={`chat-scroll${empty ? ' chat-scroll--empty' : ''}`} ref={scroll}
        onScroll={(event) => {
          const element = event.currentTarget;
          const previous = geometry.current;
          geometry.current = { height: element.scrollHeight, viewport: element.clientHeight };
          if (pinned.current && previous && (previous.height !== element.scrollHeight || previous.viewport !== element.clientHeight)) {
            element.scrollTop = element.scrollHeight;
          } else {
            pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
          }
          setJumpVisible(!pinned.current);
          if (!watchId || historyAnchor.current) return;
          const position = pinned.current ? undefined : visibleReadingPosition(element);
          if (pinned.current || position) {
            currentPosition.current = position;
            onReadingPosition(position);
          }
        }}>
        {empty ? (
          <div className="chat-welcome">
            <h1>What would you like to work on?</h1>
            <p>{setupRequired ? 'Connect a model provider to send your first message.' : 'Ask about the codebase or describe a change.'}</p>
            <div className="welcome-shortcuts">
              <button type="button" onClick={() => onFind('files')}><Icon name="file" />Find file
                <kbd>{window.pideck.platform === 'darwin' ? '⌘P' : 'Ctrl+P'}</kbd></button>
              <button type="button" onClick={() => onFind('code')}><Icon name="code" />Search code
                <kbd>{window.pideck.platform === 'darwin' ? '⌘⇧F' : 'Ctrl+Shift+F'}</kbd></button>
            </div>
          </div>
        ) : hasMessages || view?.error || historyError ? (
          <div className="chat-thread" ref={thread}>
            {view?.hasEarlier && <button className="button history-button" type="button" disabled={!connected || readingHistory}
              onClick={() => void showEarlier()}>{readingHistory ? 'Loading history…' : 'Load earlier messages'}</button>}
            {historyError && <div className="notice" role="alert"><Icon name="alert" /><span>{historyError}</span></div>}
            {entries.map(({ message, gaps }) => (
              <div className={`chat-turn chat-turn--${message.role}`} key={message.id}>
                {renderGaps(gaps)}
                <Message message={message} project={project} selection={selection} onReview={onReview} onFork={connected && !forking ? fork : undefined}
                  toolDisclosure={toolDisclosure} onToolExpand={setToolExpanded}
                  onCancelTool={canCancelTool ? cancelTool : undefined} />
              </div>
            ))}
            {renderGaps(trailingGaps)}
          </div>
        ) : null}
      </div>
      {jumpVisible && <div className="chat-jump-anchor"><button className="chat-jump" type="button" aria-label="Latest"
        title="Jump to latest message" onClick={jumpToLatest}><Icon name="arrowDown" /></button></div>}
      <div className="composer-wrap">
        {selection && <QueuedMessages selection={selection} items={view?.queued} canSteer={Boolean(view?.canSteerQueued)}
          enabled={canManageQueue}
          editingId={queueEdit?.id} onEdit={editQueuedMessage}
          onFocusComposer={() => textarea.current?.focus({ preventScroll: true })} />}
        {(draft.error || modelsError) && <div className="notice composer-notice" role="alert">
          <Icon name="alert" /><span>{draft.error ?? modelsError}</span>
          {draft.imagesUnavailable ? <>
            <button className="inline-action" type="button" disabled={imagesBusy} onClick={retryImages}>Retry images</button>
            <button className="inline-action" type="button" disabled={imagesBusy}
              onClick={() => void trackDraftAttachment(discardDraftImages(attachmentTarget))}>Discard images</button>
          </> : draft.error && queueEdit && queueReady !== queueEdit.token
            ? <button className="icon-button" type="button" aria-label="Retry queue edit" title="Retry opening queued message"
              disabled={!connected} onClick={() => { update({ error: undefined }); setQueueRetry(value => value + 1); }}><Icon name="retry" /></button>
            : modelsError && !draft.error
            ? <button className="inline-action" type="button" onClick={onRetryModels}>Retry models</button>
            : <button className="icon-button" type="button" aria-label="Dismiss chat notice"
              onClick={() => update({ error: undefined })}><Icon name="close" /></button>}
        </div>}
        {(runStatus || showRunControl || showRunClock) && <div className="composer-run" data-run-state={runState ?? 'completed'}>
          <div className="run-state" ref={runStateElement} role={runStatus ? runControlError || runState === 'failed' ? 'alert' : 'status' : undefined}>
            {(busy || agentCompacting || continuing || stopping) && !runControlError && <span className="run-state-dot" />}
            {runStatus && <span className="run-state-label">{runStatus}</span>}
            {runDetail && <code className="run-detail" title={runDetail}>{runDetail}</code>}
            {(busy || agentCompacting) && cancelScope && <span className="run-cancel-scope">{cancelScope}</span>}
          </div>
          {showRunClock && <RunClock startedAt={view!.runStartedAt!} endedAt={view?.runEndedAt} />}
          {(showRunControl || showRunClock) && <button
            className="composer-run-control" data-action={controlIsContinue ? 'continue' : 'cancel'} type="button"
            title={controlIsContinue ? 'Continue unfinished work' : cancelScope ? `Cancel run. ${cancelScope}` : 'Cancel run'}
            aria-label={controlIsContinue ? 'Continue run' : 'Cancel run'}
            disabled={!runControlEnabled} aria-busy={stopping || continuing || undefined}
            onKeyDown={event => {
              if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
            }} onClick={event => {
              if (event.detail > 1) return;
              void (controlIsContinue ? resume() : cancel());
            }}><Icon name={controlIsContinue ? 'play' : 'stop'} /></button>}
        </div>}
        <form className="composer" ref={form} onSubmit={(event) => { event.preventDefault(); void (queueEdit ? finishEdit(true) : send()); }}>
          {composerImages.length > 0 && <div className="attachments" role="group"
            aria-label={queueEdit ? 'Queued message attachments' : 'Message attachments'}>
            {composerImages.map((image, index) => (
              <div className="attachment" key={`${queueEdit?.token ?? 'draft'}/${index}`}>
                <ImageBlock image={image} alt={`Attached image ${index + 1}`} thumbnail />
                {!queueEdit && <button className="icon-button attachment-remove" type="button" aria-label={`Remove attached image ${index + 1}`}
                  title="Remove image"
                  disabled={imagesBusy}
                  onClick={() => void trackDraftAttachment(removeDraftImage(attachmentTarget, index))}><Icon name="close" width={13} height={13} /></button>}
              </div>
            ))}
          </div>}
          {mentions.panel}
          <textarea ref={textarea} id="prompt" {...mentions.attributes} value={queueEdit?.text ?? text} maxLength={draftTextLimit(queueEdit?.text ?? text)} rows={2}
            aria-label={queueEdit ? 'Edit queued message' : 'Message Pideck'} readOnly={inputReadOnly}
            placeholder={queueEdit ? queueEdit.loading ? 'Opening queued message…' : 'Edit queued message…' : queueing ? 'Write a follow-up…' : 'Message Pideck…'}
            onBlur={mentions.dismiss}
            onClick={mentions.dismiss}
            onChange={event => {
              changeText(event.currentTarget.value);
              if (!(event.nativeEvent as InputEvent).isComposing) mentions.detect(event.currentTarget);
            }}
            onCompositionEnd={event => mentions.detect(event.currentTarget)}
            onKeyDown={(event) => {
              if (mentions.keyDown(event) || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) mentions.dismiss();
              if (queueEdit && event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                void finishEdit(false);
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                if (!event.repeat) form.current?.requestSubmit();
              }
            }}
            onPaste={(event) => {
              const images = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
              if (queueEdit && images.length) {
                if (!event.clipboardData.getData('text/plain')) event.preventDefault();
                return;
              }
              if (images.length) {
                if (canAttach && !startingSession) {
                  event.preventDefault();
                  void addFiles(images);
                } else if (!event.clipboardData.getData('text/plain')) {
                  if (!startingSession) update({ error: 'Choose a model that accepts images to paste a screenshot.' });
                }
              }
            }} />
          <div className="composer-controls">
            <div className="composer-models">
              <button className="icon-button composer-attach" type="button" title="Reference a project file (@)"
                aria-label="Reference a project file" disabled={inputReadOnly} onClick={() => mentions.insert()}>
                <AtSign size={16} aria-hidden="true" /></button>
              {queueEdit ? <span className="queue-edit-label" role="img" aria-label={queueEdit.hasImages ? 'Editing queued message with images' : 'Editing queued message'}
                title={`Editing queued message${queueEdit.hasImages ? ' · existing image attachments are kept' : ''}`}>
                <Icon name="edit" width={14} height={14} />{queueEdit.hasImages && <Icon name="picture" width={14} height={14} />}
              </span> : <>
              {canAttach && <>
                <input className="image-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple ref={fileInput}
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])];
                    event.target.value = '';
                    void addFiles(files);
                  }} />
                <button className="icon-button composer-attach" type="button" title="Attach images" aria-label="Attach images"
                  disabled={imagesBusy || !canAddDraftImages(draft, canAttach)}
                  onClick={() => fileInput.current?.click()}><Icon name="image" /></button>
              </>}
              {!canChooseModel ? modelName && <span className="composer-current-model" title={modelDescription}>{modelLabel}</span> : setupRequired
                ? <button className="button provider-setup-trigger" type="button" onClick={(event) => onSettings(desiredProvider, event.currentTarget)}>
                    <Icon name="key" width={14} height={14} /> Connect a provider
                  </button>
                : models.length > 0 || savedConnectionsPending ? <ModelPicker id={modelPickerId} models={models} selected={model} label={modelLabel}
                    description={modelDescription} thinking={thinkingOptions} onLoadSavedModels={savedConnectionsPending ? onLoadSavedModels : undefined}
                    onThinkingChange={(level) => {
                      saveProjectThinking(project.id, level);
                      update({ thinking: level });
                    }}
                    onChoose={(option) => {
                      const key = modelKey(option);
                      updateDraft(current => chooseDraftModel(current, key, model && modelKey(model)));
                      onModelChosen(key);
                    }} /> : !modelsError && <span className="composer-current-model">Loading models…</span>}
              </>}
            </div>
            <div className="composer-actions">
              {queueEdit ? <div className="queue-edit-actions" role="group" aria-label="Queue edit actions">
                <button className="icon-button" type="button" aria-label="Cancel queue edit" title="Cancel editing (Esc)"
                  disabled={inputReadOnly} onClick={() => void finishEdit(false)}><Icon name="close" /></button>
                <button className="button button--primary queue-save-button" type="submit" aria-label="Save queued message"
                  title="Save queued message (Enter)" disabled={!canSaveQueue} aria-busy={queueSaving || undefined}>
                  <Icon name={queueSaving ? 'spinner' : 'check'} />
                </button>
              </div> :
              <button className="button button--primary send-button" type="submit" title={`${submitLabel} (Enter)`} aria-label={submitLabel}
                disabled={!canSend}><Icon name={queueing ? 'queue' : 'arrowUp'} width={17} height={17} /></button>}
            </div>
          </div>
        </form>
        {(composerStatus || modelRecovery) && <div className="composer-status" role="status">
          {composerStatus && <span>{composerStatus}</span>}
          {modelRecovery}
        </div>}
      </div>
    </main>
  );
}
