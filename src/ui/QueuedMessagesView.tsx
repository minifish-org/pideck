/** @jsxImportSource . */
import type { ChatView, Pideck, QueueUpdate, Selection } from '../shared/api';
import { orderQueuedMessages, updateQueuedMessage } from './chat-actions';
import { readableError } from './conversation';
import { Button, Column, Row, Text } from './jsx-runtime';

export type QueuedMessage = NonNullable<ChatView['queued']>[number];
export type QueueMove = Extract<QueueUpdate, { action: 'move' }>;
export type QueueDrop = Omit<QueueMove, 'action'>;
export type QueueUpdateState = { pending?: boolean; error?: string };

export type QueueRegion =
  | { area: 'heading' | 'actions' | 'order' | 'error' }
  | { area: 'item'; item: QueuedMessage; editing: boolean; hasPeers: boolean; draggable: boolean };

export type QueueAction = { kind: 'steer' | 'edit' | 'remove' | 'dismiss'; title?: string }
  | { kind: 'move'; direction: 'up' | 'down'; drop: QueueDrop };

export async function runQueueUpdate(state: QueueUpdateState, api: Pideck, selection: Selection, id: number,
  change: QueueUpdate, publish: () => void) {
  if (state.pending) return;
  state.pending = true;
  state.error = undefined;
  publish();
  try { await updateQueuedMessage(api, selection, id, change); }
  catch (error) { state.error = readableError(error); }
  finally {
    state.pending = false;
    publish();
  }
}

export function queueDrop(ordered: readonly QueuedMessage[], sourceId: number, targetId: number, position: QueueDrop['position']): QueueDrop | undefined {
  const source = ordered.findIndex(({ id }) => id === sourceId);
  const target = ordered.findIndex(({ id }) => id === targetId);
  if (source < 0 || target < 0 || source === target || ordered[source].delivery !== ordered[target].delivery) return;
  if (source === target + (position === 'before' ? -1 : 1)) return;
  return { targetId, position };
}

export function QueuedMessagesView({ items, canSteer, enabled, state, editingId, onEdit, onUpdate, onDismiss, showHeading = true }: {
  items: readonly QueuedMessage[];
  canSteer: boolean;
  enabled: boolean;
  state: QueueUpdateState;
  editingId?: number;
  onEdit: (id: number) => void;
  onUpdate: (id: number, change: QueueUpdate) => void;
  onDismiss?: () => void;
  showHeading?: boolean;
}) {
  const ordered = orderQueuedMessages(items);
  const heldId = editingId ?? items.find(item => item.editing)?.id;
  const blocked = !enabled || Boolean(state.pending);
  const mutable = heldId === undefined;

  return <Column gap={1}>
    {showHeading && ordered.length > 0 && <Row key="heading" queue={{ area: 'heading' }} gap={1}>
      <Text queueRole="heading" variant="title">Queued messages</Text>
      <Text queueRole="count" variant="muted">{String(ordered.length)}</Text>
    </Row>}
    {ordered.map((item, index) => {
      const previous = ordered[index - 1];
      const following = ordered[index + 1];
      const up: QueueDrop | undefined = previous?.delivery === item.delivery ? { targetId: previous.id, position: 'before' } : undefined;
      const down: QueueDrop | undefined = following?.delivery === item.delivery ? { targetId: following.id, position: 'after' } : undefined;
      const hasPeers = Boolean(up || down);
      const editing = editingId === item.id;
      const draggable = hasPeers && !blocked && mutable && !editing;
      return <Column key={item.id} queue={{ area: 'item', item, editing, hasPeers, draggable }}>
        {editing ? <Text queueRole="editing" variant="status">Editing</Text> : [
          item.delivery === 'steer' && <Text key="delivery" queueRole="delivery" variant="label">Steering</Text>,
          <Text key="preview" queueRole="preview">{item.preview}</Text>,
          (mutable || heldId === item.id) && <Column key="actions" queue={{ area: 'actions' }}>
            {mutable && canSteer && item.delivery === 'follow-up' && <Button key="steer" label="Steer current run"
              queue={{ kind: 'steer' }} disabled={blocked} onPress={() => onUpdate(item.id, { action: 'steer' })} />}
            <Button key="edit" label="Edit message" queue={{ kind: 'edit', title: item.editing ? 'Continue editing' : 'Edit message' }}
              disabled={blocked} onPress={() => onEdit(item.id)} />
            {mutable && <Button key="delete" label="Delete message" queue={{ kind: 'remove' }} disabled={blocked}
              onPress={() => onUpdate(item.id, { action: 'remove' })} />}
          </Column>,
          mutable && hasPeers && <Column key="order" queue={{ area: 'order' }}>
            {up && <Button key="up" label="Move up" queue={{ kind: 'move', direction: 'up', drop: up }} disabled={blocked}
              onPress={() => onUpdate(item.id, { action: 'move', ...up })} />}
            {down && <Button key="down" label="Move down" queue={{ kind: 'move', direction: 'down', drop: down }} disabled={blocked}
              onPress={() => onUpdate(item.id, { action: 'move', ...down })} />}
          </Column>,
        ]}
      </Column>;
    })}
    {!ordered.length && <Text queueRole="empty" variant="muted">No queued messages.</Text>}
    {state.error && <Row key="error" queue={{ area: 'error' }} gap={1}>
      <Column grow><Text queueRole="error" variant="status">{state.error}</Text></Column>
      {onDismiss && <Button label="Dismiss queue error" queue={{ kind: 'dismiss' }} onPress={onDismiss} />}
    </Row>}
  </Column>;
}
