/** @jsxImportSource . */
import type { ChatGap, ChatView, Pideck, Selection } from '../shared/api';
import { transcriptItems } from './chat';
import type { runPresentation } from './chat-actions';
import { Message, type ReviewSelection } from './Message';
import { MessageInput } from './composer';
import { Button, Column, Row, ScrollArea, Text, type ChatOutletName, type UiNode } from './jsx-runtime';

type Transcript = {
  key?: string;
  connected: boolean;
  empty: boolean;
  loading?: boolean;
  emptyText?: string;
  welcomeHint?: string;
  connectionError?: string;
  historyError?: string;
  readingHistory?: boolean;
  onReconnect: () => void;
  onEarlier: (gap?: ChatGap) => void;
  onLatest?: () => void;
  scrollToLatest?: number;
  toolDisclosure: ReadonlyMap<string, boolean>;
  onToolExpand: (id: string, expanded: boolean) => void;
  onCancelTool?: (taskId: number) => Promise<void>;
  onFork?: (entryId: number) => void;
  onCopy?: (text: string) => Promise<void>;
  onReview?: (selection: ReviewSelection) => void;
  collapseTools?: boolean;
  retainToolContent?: boolean;
};

type Composer = {
  value: string;
  queueing: boolean;
  editing?: boolean;
  opening?: boolean;
  readOnly?: boolean;
  focusRequest?: number;
  onChange: (value: string) => void;
  onSubmit: () => void;
  canSubmit: boolean;
  saving?: boolean;
  onCancelEdit?: () => void;
  run?: ReturnType<typeof runPresentation>;
  onRunControl: () => void;
  runActive?: boolean;
  runError?: boolean;
  runPending?: boolean;
  runScope?: boolean;
  showRunDetails?: boolean;
  status?: string;
  hint?: string;
  queued?: UiNode;
  modelControls?: UiNode;
  notice?: UiNode;
  attachmentPreview?: UiNode;
  statusExtra?: UiNode;
};

export function chatOutlet(name: ChatOutletName) {
  return <Column key={name} chat={{ area: 'outlet', name }} />;
}

export function ConversationView({ view, selection, api, transcript, composer }: {
  view?: ChatView | null;
  selection?: Selection;
  api: Pick<Pideck, 'invoke'>;
  transcript: Transcript;
  composer?: Composer;
}) {
  const { entries, trailingGaps } = transcriptItems(view);
  const historyDisabled = !transcript.connected || transcript.readingHistory;
  const gaps = (items: ChatGap[]) => items.map(gap =>
    <Button key={`${gap.after}:${gap.upTo}`} chatAction="history" label="Load messages here"
      disabled={historyDisabled} onPress={() => transcript.onEarlier(gap)} />);

  return <Column chat={{ area: 'conversation', empty: transcript.empty }} grow>
    {!transcript.connected && <Row key="connection" chat={{ area: 'connection', alert: Boolean(transcript.connectionError) }} gap={1}>
      <Column grow><Text variant="status">
        {transcript.connectionError ?? (view ? 'Reconnecting to the session…' : 'Opening the session…')}
      </Text></Column>
      {transcript.connectionError && <Button label="Reconnect" chatAction="reconnect" onPress={transcript.onReconnect} />}
    </Row>}
    <ScrollArea key={transcript.key ?? 'transcript'} label="Conversation" grow followEnd
      scrollToEnd={transcript.scrollToLatest} chat={{ empty: transcript.empty }}>
      {transcript.empty ? <Column chat={{ area: 'welcome' }}>
        <Text chatRole="heading" variant="title">{transcript.emptyText ?? 'What would you like to work on?'}</Text>
        {transcript.welcomeHint && <Text chatRole="welcome-hint">{transcript.welcomeHint}</Text>}
      </Column> : Boolean(view?.hasEarlier || entries.length || trailingGaps.length || view?.error || transcript.loading || transcript.historyError) &&
        <Column key="thread" chat={{ area: 'thread' }} variant="transcript" gap={1}>
          {view?.hasEarlier && <Button key="earlier" chatAction="history" label={transcript.readingHistory ? 'Loading history…' : 'Load earlier messages'}
            disabled={historyDisabled} onPress={() => transcript.onEarlier()} />}
          {transcript.historyError && <Column key="history-error" chat={{ area: 'history-error' }}><Text>{transcript.historyError}</Text></Column>}
          {entries.map(({ message, gaps: messageGaps }) =>
            <Column key={message.id} chat={{ area: 'turn', role: message.role }}>
              {gaps(messageGaps)}
              {Message({ ...transcript, message, selection, api })}
            </Column>)}
          {gaps(trailingGaps)}
          {transcript.loading && <Text variant="status">Loading conversation…</Text>}
        </Column>}
    </ScrollArea>
    {transcript.onLatest && <Column key="jump" chat={{ area: 'jump' }}>
      <Button chatAction="latest" label="Jump to latest message" onPress={transcript.onLatest} />
    </Column>}
    {composer && <ComposerView key="composer" view={view} composer={composer} fieldKey={transcript.key} />}
  </Column>;
}

function ComposerView({ view, composer, fieldKey }: { view?: ChatView | null; composer: Composer; fieldKey?: string }) {
  const { run, showRunDetails } = composer;
  const timing = run?.showRunClock && view?.runStartedAt !== undefined
    ? { startedAt: view.runStartedAt, endedAt: view.runEndedAt } : undefined;
  const showControl = run?.showRunControl || Boolean(timing);
  return <Column chat={{ area: 'composer' }} variant="composer">
    {composer.queued}
    {composer.notice}
    {(run?.runStatus || showControl) && <Row key="run" gap={1}
      chat={{ area: 'run', state: run?.runState, active: composer.runActive, error: composer.runError,
        pending: composer.runPending, cancelScope: run?.cancelScope }}>
      <Column grow>
        {run?.runStatus && <Text chatRole="run-status" variant="status">{run.runStatus}</Text>}
        {showRunDetails && run?.runDetail && <Text chatRole="run-detail">{run.runDetail}</Text>}
        {showRunDetails && composer.runScope && run?.cancelScope && <Text chatRole="run-scope">{run.cancelScope}</Text>}
      </Column>
      {timing && <Text key="clock" clock={timing} variant="muted">{''}</Text>}
      {showControl && <Button chatAction={run?.controlIsContinue ? 'continue' : 'stop'}
        label={run?.controlIsContinue ? 'Continue' : 'Stop'} onPress={composer.onRunControl} disabled={!run?.runControlEnabled} />}
    </Row>}
    <Column key="form" chat={{ area: 'form', onSubmit: composer.onSubmit, onCancelEdit: composer.onCancelEdit }}>
      {composer.attachmentPreview}
      <MessageInput key={fieldKey ?? 'prompt'} value={composer.value} queueing={composer.queueing} editing={composer.editing}
        opening={composer.opening} readOnly={composer.readOnly} focusRequest={composer.focusRequest}
        onChange={composer.onChange} onSubmit={composer.onSubmit} />
      <Row key="controls" chat={{ area: 'controls' }} gap={1}>
        {composer.modelControls}
        <Column grow>
          {composer.hint && <Text chatRole="input-hint" variant="hint">{composer.hint}</Text>}
        </Column>
        <Row chat={{ area: 'actions' }} gap={1}>
          {composer.onCancelEdit && <Button label="Cancel queue edit" chatAction="cancel-edit" onPress={composer.onCancelEdit}
            disabled={composer.readOnly} />}
          <Button label={composer.editing ? 'Save queued message' : composer.queueing ? 'Queue next' : 'Send'}
            chatAction={composer.editing ? 'save-edit' : 'send'} variant="primary" onPress={composer.onSubmit}
            disabled={!composer.canSubmit} pending={composer.saving} />
        </Row>
      </Row>
    </Column>
    {(composer.status || composer.statusExtra) && <Row key="status" chat={{ area: 'status' }}>
      {composer.status && <Text variant="status">{composer.status}</Text>}
      {composer.statusExtra}
    </Row>}
  </Column>;
}
