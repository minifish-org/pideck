import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ChatGap, ChatView, Commands, ImageInput, ModelOption, Project, Session, SessionActivity } from '../shared/api';
import { Icon } from './Icons';
import type { ReviewSelection } from '../ui/Message';
import { readableError, useConversation } from './conversation';
import { ModelPicker } from './ModelPicker';
import { thinkingLabels } from '../ui/ModelPickerView';
import { conversationHasContent, modelKey } from '../ui/chat';
import {
  acknowledgeDraft, beginQueueEdit, cancelRun, chooseDraftModel, claimQueueEdit, composerState, continueRun, editDraftText, finishQueueEdit,
  runPresentation, sendDraft,
} from '../ui/chat-actions';
import type { RunControlState, RunControlTracker } from '../ui/chat-actions';
import { chatOutlet, ConversationView } from '../ui/ConversationView';
import { newSessionDraft, retainQueueEditText } from '../ui/draft';
import type { Attachment, Draft } from '../ui/draft';
import { appendDraftImages, discardDraftImages, draftImagesBusy, removeDraftImage, restoreDraftImages } from '../ui/draft-attachments';
import { AttachmentRecovery, ChooseAttachments, DraftAttachmentList } from '../ui/DraftAttachments';
import { QueuedMessages } from './QueuedMessages';
import { DesktopConversation } from './DesktopConversation';
import { DesktopAttachments } from './DraftAttachments';
import { useReadSessionActivity } from './session-activity';
import type { ReadingPosition } from './preferences';
import { flushDraftWrite, hydrateDraftImages, persistDraftImages, trackDraftAttachment } from './preferences';
import { readProjectThinking, saveProjectThinking } from './thinking-preference';
import './chat.css';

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

export function Chat({ project, session, activityReceipt, models, modelsReady, modelsError, savedConnectionsPending, defaultModel, draft, updateDraft,
  readingPosition, onReadingPosition, onModelChosen, onSettings, onRetryModels, onLoadSavedModels, onReview, onWorkspaceChange, onSent, onStarted, onFork }: {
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
  const attachmentList = DraftAttachmentList({
    images: queueEdit ? (queueContent?.token === queueEdit.token ? queueContent.images : []) : attachments,
    listKey: queueEdit?.token, queued: Boolean(queueEdit), disabled: draftImagesBusy(draft),
    onRemove: queueEdit ? undefined : index => { void trackDraftAttachment(removeDraftImage(attachmentTarget, index)); },
  });
  const attachmentRecovery = AttachmentRecovery({
    draft,
    onRestore: () => { void restoreDraftImages(updateDraft, async () => {
      const restored = await hydrateDraftImages({ [project.id]: { [attachmentDraftId]: draft } }, window.pideck);
      return restored[project.id][attachmentDraftId].attachments;
    }); },
    onDiscard: () => { void trackDraftAttachment(discardDraftImages(attachmentTarget)); },
  });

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

  const run = runPresentation(view, runControl, connected, draft.sending, queueSaving);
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

  const tree = ConversationView({
    view, selection, api: window.pideck,
    transcript: {
      connected, empty, connectionError: connectionError ?? undefined, historyError, readingHistory,
      welcomeHint: setupRequired ? 'Connect a model provider to send your first message.' : 'Ask about the codebase or describe a change.',
      onReconnect: retry, onEarlier: gap => { void showEarlier(gap); }, onLatest: jumpVisible ? jumpToLatest : undefined,
      toolDisclosure, onToolExpand: setToolExpanded, retainToolContent: true, onReview,
      onCancelTool: canCancelTool ? cancelTool : undefined,
      onFork: connected && !forking ? entryId => { void fork(entryId); } : undefined,
      onCopy: text => window.pideck.invoke('clipboard:write', { text }),
    },
    composer: {
      value: queueEdit?.text ?? text, queueing, editing: Boolean(queueEdit), opening: queueEdit?.loading,
      readOnly: inputReadOnly,
      onChange: value => updateDraft(current => editDraftText(current, value, queueEdit?.id)),
      onSubmit: () => { void (queueEdit ? finishEdit(true) : send()); },
      onCancelEdit: queueEdit ? () => { void finishEdit(false); } : undefined,
      canSubmit: queueEdit ? canSaveQueue : canSend, saving: queueSaving, run,
      onRunControl: () => { void (run.controlIsContinue ? resume() : cancel()); },
      runActive: busy || agentCompacting || continuing || stopping, runScope: busy || agentCompacting,
      runError: Boolean(runControlError), runPending: stopping || continuing, showRunDetails: true,
      status: composerStatus, statusExtra: modelRecovery ? chatOutlet('status') : undefined,
      queued: chatOutlet('queued'), notice: chatOutlet('notice'),
      attachmentPreview: attachmentList ?? undefined, modelControls: chatOutlet('model'),
    },
  });
  return <DesktopConversation tree={tree} project={project} selection={selection} onReview={onReview}
    scroll={scroll} thread={thread} form={form} textarea={textarea} runState={runStateElement}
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
    }}
    outlets={{
      queued: selection && <QueuedMessages selection={selection} items={view?.queued} canSteer={Boolean(view?.canSteerQueued)}
        enabled={canManageQueue}
        editingId={queueEdit?.id} onEdit={editQueuedMessage}
        onFocusComposer={() => textarea.current?.focus({ preventScroll: true })} />,
      notice: (draft.error || modelsError) && <div className="notice composer-notice" role="alert">
        <Icon name="alert" /><span>{draft.error ?? modelsError}</span>
        {draft.imagesUnavailable ? <DesktopAttachments tree={attachmentRecovery} />
          : draft.error && queueEdit && queueReady !== queueEdit.token
          ? <button className="icon-button" type="button" aria-label="Retry queue edit" title="Retry opening queued message"
            disabled={!connected} onClick={() => { update({ error: undefined }); setQueueRetry(value => value + 1); }}><Icon name="retry" /></button>
          : modelsError && !draft.error
          ? <button className="inline-action" type="button" onClick={onRetryModels}>Retry models</button>
          : <button className="icon-button" type="button" aria-label="Dismiss chat notice"
            onClick={() => update({ error: undefined })}><Icon name="close" /></button>}
      </div>,
      model: <div className="composer-models">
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
          <DesktopAttachments tree={ChooseAttachments({ draft, supported: canAttach, onChoose: () => fileInput.current?.click() })} />
        </>}
        {!canChooseModel ? modelName && <span className="composer-current-model" title={modelDescription}>{modelLabel}</span> : setupRequired
          ? <button className="button provider-setup-trigger" type="button" onClick={(event) => onSettings(desiredProvider, event.currentTarget)}>
              <Icon name="key" width={14} height={14} /> Connect a provider
            </button>
          : models.length > 0 || savedConnectionsPending ? <ModelPicker id={modelPickerId} models={models} selected={model} label={modelLabel}
              description={modelDescription} thinking={thinking} onLoadSavedModels={savedConnectionsPending ? onLoadSavedModels : undefined}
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
      </div>,
      status: modelRecovery,
    }} />
}
