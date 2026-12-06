/** @jsxImportSource . */
import type { Commands } from '../shared/api';
import { Button, Column, Row, Text, Textarea } from './jsx-runtime';
import type { SessionDetailsController, SessionDetailsState } from './session-details';

export type SessionDetailsRegion =
  | { area: 'heading' | 'usage' | 'table' | 'table-head' | 'compaction' | 'actions' }
  | { area: 'usage-state'; state: 'loading' | 'empty' | 'error' }
  | { area: 'usage-row'; kind: 'model' | 'tool' | 'total' };

const tokens = new Intl.NumberFormat();
const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const compactionMessages: Record<Commands['chat:compact'][1], string> = {
  compacted: 'Context compacted.',
  nothing: 'There are no earlier messages to compact yet.',
  stale: 'This summary was superseded by a newer context.',
  cancelled: 'Compaction stopped.',
};

function UsageRow({ name, count, cost, kind }: { name: string; count: number; cost: number; kind: 'model' | 'tool' | 'total' }) {
  return <Row gap={1} sessionDetails={{ area: 'usage-row', kind }}>
    <Column grow>
      <Text variant={kind === 'total' ? 'label' : undefined}>{name}</Text>
      {kind === 'tool' && <Text variant="muted">Tool</Text>}
    </Column>
    <Text>{tokens.format(count)}</Text>
    <Text>{dollars.format(cost)}</Text>
  </Row>;
}

export function SessionDetailsView({ name, state, details, onClose, closeFocus, closeLabel = 'Close session details' }: {
  name: string;
  state: SessionDetailsState;
  details: SessionDetailsController;
  onClose: () => void;
  closeFocus?: number;
  closeLabel?: string;
}) {
  const { usage, usageError, instructions, compacting, outcome, compactionError } = state;
  const submit = () => { void details.compact(); };

  return <Column gap={1}>
    <Row key="heading" sessionDetails={{ area: 'heading' }} gap={1}>
      <Column grow><Text variant="title">Session details</Text></Column>
      <Button label={closeLabel} onPress={onClose} focusRequest={closeFocus} />
    </Row>
    <Text variant="muted">{name}</Text>
    <Column key="usage" sessionDetails={{ area: 'usage' }} gap={1}>
      <Text variant="label">Usage</Text>
      {usageError ? <Row sessionDetails={{ area: 'usage-state', state: 'error' }} gap={1}>
        <Column grow><Text variant="status">{usageError}</Text></Column>
        <Button label="Retry" onPress={() => { void details.loadUsage(); }} />
      </Row> : !usage || !usage.length ?
        <Row sessionDetails={{ area: 'usage-state', state: usage ? 'empty' : 'loading' }}>
          <Text variant="status">{usage ? 'No usage recorded yet.' : 'Loading usage…'}</Text>
        </Row> : <Column sessionDetails={{ area: 'table' }}>
          <Row sessionDetails={{ area: 'table-head' }} gap={1}><Column grow><Text>Model or tool</Text></Column>
            <Text>Tokens</Text><Text>Estimated cost</Text></Row>
          {usage.map(item =>
            <UsageRow key={`${item.kind}:${item.name}`} name={item.name} kind={item.kind} count={item.tokens} cost={item.estimatedUsd} />)}
          <UsageRow key="total" name="Total" kind="total"
            count={usage.reduce((sum, item) => sum + item.tokens, 0)} cost={usage.reduce((sum, item) => sum + item.estimatedUsd, 0)} />
        </Column>}
    </Column>
    <Column key="compact" sessionDetails={{ area: 'compaction' }} gap={1}>
      <Text variant="label">Compact context</Text>
      <Text variant="muted">Summarize earlier messages for the model. Your full history stays available.</Text>
      <Textarea label="Summary focus (optional)" placeholder="Summary focus (optional)" value={instructions} readOnly={compacting}
        onChange={details.setInstructions} onSubmit={submit} />
      <Column sessionDetails={{ area: 'actions' }} gap={1}>
        <Button label={compacting ? 'Compacting…' : 'Compact context'} variant="primary" disabled={compacting} onPress={submit} />
        {outcome && <Text variant="status">{compactionMessages[outcome]}</Text>}
      </Column>
      {compactionError && <Text variant="status">{compactionError}</Text>}
    </Column>
  </Column>;
}
