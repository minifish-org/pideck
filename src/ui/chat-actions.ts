import type { ChatView, Commands, ModelOption, Pideck, QueueUpdate, Selection, Session, StartChat, Thinking } from '../shared/api';
import { conversationBusy, defaultThinking, modelKey, resolveModel, runPhase, selectedModelKey, stopConversation, submitMessage } from './chat';
import { readableError } from './conversation';
import { completeAttempt, draftRequestId, draftTextLimit } from './draft';
import type { Draft, QueuedDraftEdit, SendAttempt } from './draft';

type DraftUpdate = (change: (current: Draft) => Draft) => void;

export type RunControlState = { stopping: boolean; continuing: boolean; error?: string };
export type RunControlTracker = {
  pending?: 'cancel' | 'continue';
  request?: { failureTaskId?: number; requestId: string };
};

type ComposerOptions = {
  draft: Draft;
  view: ChatView | null;
  models: ModelOption[];
  connected: boolean;
  selection?: Selection;
  defaultModel?: string;
  savedConnectionsPending?: boolean;
  readProjectThinking?: () => Thinking | undefined;
  stopping?: boolean;
  continuing?: boolean;
  queueSaving?: boolean;
  queueReady?: string;
};

export function composerState({
  draft, view, models, connected, selection, defaultModel, savedConnectionsPending, readProjectThinking,
  stopping, continuing, queueSaving, queueReady,
}: ComposerOptions) {
  const { text, attachments, queueEdit } = draft;
  const busy = conversationBusy(view);
  const agentCompacting = view?.activity?.kind === 'compacting';
  const activeKey = view?.model && modelKey(view.model);
  const desiredModel = selectedModelKey(view, draft.model, defaultModel);
  const model = resolveModel(models, desiredModel);
  const awaitingSavedModel = Boolean(savedConnectionsPending && !model?.configured);
  const canAttach = Boolean(model?.configured || awaitingSavedModel) && (model?.supportsImages ?? awaitingSavedModel);
  const canChooseModel = !busy && !agentCompacting && !continuing && !queueEdit;
  const canCancelTool = Boolean(selection && connected && !stopping && view?.status !== 'cancelling');
  const canManageQueue = canCancelTool && !continuing;
  const queueEditReady = Boolean(queueEdit && queueReady === queueEdit.token);
  const inputReadOnly = Boolean(queueSaving || queueEdit && !queueEditReady);
  function resolveThinking(option: ModelOption | undefined): Thinking {
    const preferred = busy ? view?.thinking : draft.thinking ?? (option && modelKey(option) === activeKey ? view?.thinking : undefined);
    if (preferred && option?.thinking.includes(preferred)) return preferred;
    return defaultThinking(option?.thinking ?? [], busy ? undefined : readProjectThinking?.());
  }
  const hasDraft = Boolean(text.trim() || attachments.length);
  const canSend = !queueEdit && connected && !agentCompacting && !stopping && !continuing && !draft.sending && !draft.reading
    && view?.status !== 'cancelling' && Boolean(model?.configured || awaitingSavedModel)
    && hasDraft && !draft.imagesUnavailable && (!attachments.length || canAttach);
  const canSaveQueue = Boolean(canManageQueue && queueEdit && queueEditReady && !queueSaving && !draft.sending
    && view?.queued?.some(item => item.id === queueEdit.id) && (queueEdit.text.trim() || queueEdit.hasImages));
  const queueing = (busy || Boolean(view?.queued?.some(item => item.editing))) && !agentCompacting;
  return {
    busy, agentCompacting, activeKey, desiredModel, model, awaitingSavedModel, canAttach, resolveThinking,
    thinking: resolveThinking(model), hasDraft, canSend, canSaveQueue, canChooseModel, canCancelTool, canManageQueue,
    queueing, queueEditReady, inputReadOnly,
  };
}

export type ComposerState = ReturnType<typeof composerState>;
type LoadSavedModels = () => Promise<ModelOption[]>;

export function chooseDraftModel(current: Draft, key: string, previousKey?: string): Draft {
  return { ...current, model: key, thinking: previousKey === key ? current.thinking : undefined, error: undefined };
}

export function editDraftText(current: Draft, value: string, editId?: number): Draft {
  const previous = editId === undefined ? current.text : current.queueEdit?.text ?? '';
  // A merged or recovered draft can exceed the limit for new input. Let the
  // user shorten it without discarding the remainder of the draft.
  if (value.length > draftTextLimit(previous)) return current;
  if (editId === undefined) return { ...current, text: value, pendingRequestId: undefined, error: undefined };
  if (current.queueEdit?.id !== editId) return current;
  return { ...current, queueEdit: { ...current.queueEdit, text: value }, error: undefined };
}

export function orderQueuedMessages(items: readonly NonNullable<ChatView['queued']>[number][]) {
  return items.toSorted((left, right) => Number(right.delivery === 'steer') - Number(left.delivery === 'steer'));
}

export function updateQueuedMessage(api: Pideck, selection: Selection, id: number, change: QueueUpdate) {
  return api.invoke('chat:queue-update', { ...selection, id, ...change });
}

export function beginQueueEdit(current: Draft, id: number): Draft {
  if (current.queueEdit) return current;
  return { ...current,
    queueEdit: { id, token: crypto.randomUUID(), text: '', original: '', hasImages: false, loading: true }, error: undefined };
}

type QueueEditContent = Commands['chat:queue-edit-start'][1];

export async function claimQueueEdit({
  api, selection, edit, updateDraft, isActive, onAcquired,
}: {
  api: Pideck;
  selection: Selection;
  edit: QueuedDraftEdit;
  updateDraft: DraftUpdate;
  isActive: () => boolean;
  onAcquired: (content: QueueEditContent) => void;
}) {
  try {
    const content = await api.invoke('chat:queue-edit-start', { ...selection, id: edit.id, token: edit.token });
    if (!isActive()) return;
    const { token, text, images } = content;
    const hasImages = images.length > 0;
    onAcquired(content);
    updateDraft(current => current.queueEdit?.token === edit.token
      ? { ...current, error: undefined, queueEdit: current.queueEdit.loading
        ? { id: edit.id, token, text, original: text, hasImages }
        : { ...current.queueEdit, token, hasImages } }
      : current);
  } catch (error) {
    if (isActive()) updateDraft(current => current.queueEdit?.token === edit.token
      ? { ...current, error: readableError(error) } : current);
  }
}

export async function finishQueueEdit({
  api, selection, edit, save, canSave, ready, saving, updateDraft, setSaving, onSettled,
}: {
  api: Pideck;
  selection?: Selection;
  edit?: QueuedDraftEdit;
  save: boolean;
  canSave: boolean;
  ready?: string;
  saving: boolean;
  updateDraft: DraftUpdate;
  setSaving: (saving: boolean) => void;
  onSettled?: () => void;
}) {
  if (!edit || !selection || saving || ready !== edit.token || (save && !canSave)) return;
  setSaving(true);
  updateDraft(current => ({ ...current, error: undefined }));
  try {
    await api.invoke('chat:queue-edit-finish', { ...selection, id: edit.id, token: edit.token, ...(save ? { text: edit.text } : {}) });
    updateDraft(current => current.queueEdit?.token === edit.token ? { ...current, queueEdit: undefined, error: undefined } : current);
  } catch (error) {
    updateDraft(current => current.queueEdit?.token === edit.token ? { ...current, error: readableError(error) } : current);
  } finally {
    setSaving(false);
    onSettled?.();
  }
}

export function acknowledgeDraft(current: Draft, captured: Pick<Draft, 'attempt' | 'pendingRequestId'>, view: ChatView | null): Draft {
  const { attempt, pendingRequestId } = captured;
  const id = attempt?.requestId ?? pendingRequestId;
  if (!id || !view || !(view.messages.some(message => message.requestId === id) || view.queued?.some(item => item.requestId === id))) {
    return current;
  }
  if (attempt) return completeAttempt(current, attempt);
  return current.pendingRequestId === id ? {
    ...current, text: '', pendingRequestId: undefined, attachments: [],
    attachmentsKey: undefined, imagesUnavailable: undefined, reading: false,
  } : current;
}

export async function sendDraft({
  api, projectId, selection, draft, composer, updateDraft, loadSavedModels, isActive, onPending, onSent, onStarted,
}: {
  api: Pideck;
  projectId: string;
  selection?: Selection;
  draft: Draft;
  composer: ComposerState;
  updateDraft: DraftUpdate;
  loadSavedModels?: LoadSavedModels;
  isActive?: () => boolean;
  onPending?: () => Promise<unknown> | void;
  onSent?: () => void;
  onStarted: (session: Session) => void;
}) {
  if (!composer.canSend) return;
  const { text, attachments } = draft;
  const requestId = draftRequestId(draft) ?? crypto.randomUUID();
  const attempt: SendAttempt = { text, attachments, requestId };
  updateDraft(current => ({ ...current, attempt, sending: true, error: undefined }));
  try {
    const checkpoint = onPending?.();
    if (checkpoint) await checkpoint;
    const { awaitingSavedModel, desiredModel } = composer;
    const destination = awaitingSavedModel && loadSavedModels
      ? resolveModel(await loadSavedModels(), desiredModel) : composer.model;
    if (awaitingSavedModel && isActive && !isActive()) {
      updateDraft(current => current.attempt?.requestId === requestId ? { ...current, sending: false } : current);
      return;
    }
    if (!destination?.configured) throw new Error(desiredModel
      ? 'The selected model is unavailable. Choose another model or check its connection.'
      : 'Connect a model provider to send your message.');
    if (attachments.length && !destination.supportsImages) throw new Error('Choose a model that accepts images.');
    const input: StartChat = {
      projectId, requestId, text, model: { provider: destination.provider, id: destination.id },
      thinking: composer.resolveThinking(destination),
      images: attachments.length ? attachments.map(({ data, mimeType }) => ({ data, mimeType })) : undefined,
    };
    if (selection) {
      await submitMessage(api, input, selection, composer.queueing);
      updateDraft(current => completeAttempt(current, attempt));
      onSent?.();
    } else {
      onStarted(await submitMessage(api, input, undefined, false));
    }
  } catch (error) {
    updateDraft(current => current.attempt?.requestId === attempt.requestId
      ? { ...current, sending: false, error: readableError(error) }
      : current);
  }
}

type RunAction = {
  api: Pideck;
  selection?: Selection;
  control: RunControlTracker;
  update: (patch: Partial<RunControlState>) => void;
};

export async function cancelRun({ api, selection, control, update }: RunAction) {
  if (!selection || control.pending) return;
  control.pending = 'cancel';
  update({ stopping: true, error: undefined });
  try {
    await stopConversation(api, selection);
  } catch (error) {
    update({ error: readableError(error) });
  } finally {
    control.pending = undefined;
    update({ stopping: false });
  }
}

export async function continueRun({
  api, selection, view, composer, loadSavedModels, control, update, onAccepted,
}: RunAction & {
  view: ChatView | null;
  composer: ComposerState;
  loadSavedModels?: LoadSavedModels;
  onAccepted?: () => void;
}) {
  if (!selection || !view?.canContinue || control.pending || composer.busy) return;
  control.pending = 'continue';
  update({ continuing: true, error: undefined });
  const failureTaskId = view.runOutcome?.taskId;
  if (!control.request || control.request.failureTaskId !== failureTaskId) {
    control.request = { failureTaskId, requestId: crypto.randomUUID() };
  }
  try {
    const { awaitingSavedModel, desiredModel } = composer;
    const destination = awaitingSavedModel && loadSavedModels
      ? resolveModel(await loadSavedModels(), desiredModel) : composer.model;
    if (!destination?.configured) throw new Error('Connect this model provider or choose an available model.');
    await api.invoke('chat:continue', {
      ...selection, requestId: control.request.requestId,
      model: { provider: destination.provider, id: destination.id }, thinking: composer.resolveThinking(destination),
    });
    onAccepted?.();
  } catch (error) {
    update({ error: readableError(error), continuing: false });
  } finally {
    control.pending = undefined;
  }
}

export function runPresentation(
  view: ChatView | null, { stopping, continuing, error }: RunControlState, connected: boolean, sending?: boolean, queueSaving?: boolean,
) {
  const busy = conversationBusy(view);
  const compacting = view?.activity?.kind === 'compacting';
  const retryTime = view?.activity?.kind === 'retrying' && view.activity.retryAt
    ? new Date(view.activity.retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : undefined;
  const progress = busy && view ? runPhase(view.messages) : undefined;
  const runOutcome = !busy && !compacting ? view?.runOutcome : undefined;
  const runState = continuing ? 'continuing' : stopping || view?.status === 'cancelling' ? 'cancelling'
    : busy || compacting ? 'running' : runOutcome?.kind ?? (view?.error || error ? 'failed' : view?.canContinue ? 'ready' : undefined);
  const runStatus = error ?? (continuing ? 'Continuing…'
    : stopping || view?.status === 'cancelling' ? 'Cancelling…'
    : compacting ? 'Summarizing context…'
    : view?.activity?.kind === 'retrying' ? retryTime ? `Model retry scheduled for ${retryTime}` : 'Retrying the model…'
    : view?.activity?.kind === 'waiting' ? 'Waiting for the provider…'
    : progress?.label ?? (runOutcome?.kind === 'cancelled' ? 'Cancelled' : runOutcome?.message ?? view?.error
      ?? (view?.canContinue ? 'Ready to continue' : undefined)));
  const runDetail = progress?.label === runStatus ? progress?.detail : undefined;
  const queuedCount = view?.queued?.length ?? 0;
  const cancelScope = queuedCount ? `Cancel also withdraws ${queuedCount} queued message${queuedCount === 1 ? '' : 's'}.` : undefined;
  const controlIsContinue = continuing || !busy && !compacting && !stopping && Boolean(view?.canContinue);
  const showRunControl = busy || compacting || stopping || continuing || view?.canContinue;
  const runControlEnabled = showRunControl && connected && !stopping && !continuing && view?.status !== 'cancelling' && !sending && !queueSaving;
  const showRunClock = view?.runStartedAt !== undefined && Number.isFinite(view.runStartedAt)
    && (view.runEndedAt === undefined || Number.isFinite(view.runEndedAt));
  return { runState, runStatus, runDetail, cancelScope, controlIsContinue, showRunControl, runControlEnabled, showRunClock };
}
