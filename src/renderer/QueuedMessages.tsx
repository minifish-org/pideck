import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import type { ChatView, QueueUpdate, Selection } from '../shared/api';
import type { UiNode } from '../ui/jsx-runtime';
import { queueDrop, QueuedMessagesView, runQueueUpdate, type QueueDrop, type QueueUpdateState } from '../ui/QueuedMessagesView';
import { Icon } from './Icons';

function QueueActions({ nodes }: { nodes: UiNode[] }) {
  return <div className="queue-actions" role="group" aria-label="Queued message actions">
    {nodes.map(node => {
      if (node.kind !== 'button') return null;
      const { queue, label, disabled, onPress } = node.props;
      if (!queue || queue.kind === 'move' || queue.kind === 'dismiss') return null;
      const { kind } = queue;
      return <button key={kind} className={`icon-button queue-action-${kind === 'remove' ? 'delete' : kind}`} type="button"
        aria-label={label} title={queue.title ?? label} aria-disabled={disabled || undefined}
        onClick={() => { if (!disabled) onPress(); }}>
        {kind === 'steer' ? 'Steer' : <Icon name={kind === 'edit' ? 'edit' : 'trash'} />}
      </button>;
    })}
  </div>;
}

export function QueuedMessages({ selection, items = [], canSteer, enabled, editingId, onEdit, onFocusComposer }: {
  selection: Selection;
  items?: ChatView['queued'];
  canSteer: boolean;
  enabled: boolean;
  editingId?: number;
  onEdit: (id: number) => void;
  onFocusComposer: () => void;
}) {
  const queue = useRef<QueueUpdateState>({});
  const [, redraw] = useState(0);
  const [drag, setDrag] = useState<{ id: number; over?: QueueDrop }>();
  const dragSource = useRef<number | undefined>(undefined);
  const list = useRef<HTMLOListElement>(null);
  const restore = useRef<{ id: number; removed?: number; steered?: true; move?: QueueDrop } | undefined>(undefined);
  const publish = () => redraw(value => value + 1);
  const tree = QueuedMessagesView({
    items, canSteer, enabled, editingId, state: queue.current, onUpdate: update,
    onEdit: id => { if (enabled && !queue.current.pending) onEdit(id); },
    onDismiss: () => { queue.current.error = undefined; publish(); },
  });
  const content = tree.kind === 'column' ? tree.props.children : [];
  const rows = content.flatMap(node => node.kind === 'column' && node.props.queue?.area === 'item'
    ? [{ node, region: node.props.queue }] : []);
  const ordered = rows.map(({ region }) => region.item);
  const canReorder = rows.some(({ region }) => region.draggable);
  const heading = content.find(node => node.kind === 'row' && node.props.queue?.area === 'heading');
  const notice = content.find(node => node.kind === 'row' && node.props.queue?.area === 'error');

  function clearDrag() {
    dragSource.current = undefined;
    setDrag(undefined);
  }

  useLayoutEffect(() => {
    if (dragSource.current !== undefined && (!canReorder || !items.some(({ id }) => id === dragSource.current))) clearDrag();
  }, [canReorder, items]);

  useLayoutEffect(() => {
    const focus = restore.current;
    if (!focus || items.some(({ id, delivery }) => id === focus.removed
      || (focus.steered && canSteer && id === focus.id && delivery === 'follow-up'))) return;
    if (focus.move) {
      const from = items.findIndex(({ id }) => id === focus.id);
      const to = items.findIndex(({ id }) => id === focus.move?.targetId);
      if (from >= 0 && to >= 0 && (from < to) !== (focus.move.position === 'before')) return;
    }
    const row = list.current?.querySelector(`[data-queue-id="${focus.id}"]`);
    const target = (focus.move && row?.querySelector<HTMLElement>('.queued-message[tabindex]'))
      || row?.querySelector<HTMLElement>(editingId === undefined ? '.queue-action-edit' : '.queue-actions button:not([aria-disabled="true"])');
    restore.current = undefined;
    if (document.activeElement === document.body) {
      if (target) target.focus({ preventScroll: !focus.move });
      else onFocusComposer();
    } else if (focus.move && target && target === document.activeElement) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [canSteer, editingId, items, onFocusComposer]);

  async function update(id: number, change: QueueUpdate) {
    if (!enabled || queue.current.pending) return;
    if (change.action === 'steer') restore.current = { id, steered: true };
    if (change.action === 'remove') {
      const index = ordered.findIndex(item => item.id === id);
      restore.current = { id: ordered[index + 1]?.id ?? ordered[index - 1]?.id ?? id, removed: id };
    }
    await runQueueUpdate(queue.current, window.pideck, selection, id, change, publish);
    if (queue.current.error && (restore.current?.removed === id || restore.current?.id === id)) restore.current = undefined;
  }

  function dropAt(event: DragEvent<HTMLOListElement>): QueueDrop | undefined {
    const source = dragSource.current;
    if (!canReorder || queue.current.pending || source === undefined || !(event.target instanceof Element)) return;
    // A drop on the insertion line can land in the gap between rows.
    const row = event.target.closest('[data-queue-id]')
      ?? Array.from(event.currentTarget.children).find(child => event.clientY < child.getBoundingClientRect().bottom)
      ?? event.currentTarget.lastElementChild;
    if (!row) return;
    const bounds = row.getBoundingClientRect();
    const before = event.clientY < bounds.top + bounds.height / 2;
    return queueDrop(ordered, source, Number(row.getAttribute('data-queue-id')), before ? 'before' : 'after');
  }

  if (!rows.length && !notice) return null;

  const headingText = heading?.kind === 'row' ? heading.props.children.filter(node => node.kind === 'text') : [];
  const noticeBody = notice?.kind === 'row' ? notice.props.children.find(node => node.kind === 'column') : undefined;
  const noticeText = noticeBody?.props.children.find(node => node.kind === 'text');
  const dismiss = notice?.kind === 'row' ? notice.props.children.find(node => node.kind === 'button')?.props : undefined;

  return <div className="queued-messages">
    {rows.length > 0 && <>
      <div className="queued-heading" aria-hidden="true">{headingText[0]?.props.children} <span>{headingText[1]?.props.children}</span></div>
      <ol className="queued-list" aria-label="Queued messages" ref={list}
        onDragOver={(event) => {
          const id = dragSource.current;
          if (id === undefined) return;
          const over = dropAt(event);
          event.dataTransfer.dropEffect = over ? 'move' : 'none';
          if (over) event.preventDefault();
          setDrag(current => current?.over?.targetId === over?.targetId && current?.over?.position === over?.position
            ? current : { id, over });
        }}
        onDragLeave={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDrag(current => current?.over ? { id: current.id } : current);
        }}
        onDrop={(event) => {
          const id = dragSource.current;
          if (id === undefined) return;
          event.preventDefault();
          const over = dropAt(event);
          clearDrag();
          if (over) void update(id, { action: 'move', ...over });
        }}>
        {rows.map(({ node, region: { item, editing, hasPeers, draggable } }) => {
          const texts = node.props.children.filter(child => child.kind === 'text');
          const preview = texts.find(child => child.props.queueRole === 'preview')?.props.children;
          const delivery = texts.find(child => child.props.queueRole === 'delivery')?.props.children;
          const editingLabel = texts.find(child => child.props.queueRole === 'editing')?.props.children;
          const controls = node.props.children.filter(child => child.kind === 'column');
          const actions = controls.find(child => child.props.queue?.area === 'actions');
          const order = controls.find(child => child.props.queue?.area === 'order');
          return <li key={item.id} data-queue-id={item.id} data-delivery={item.delivery}
            data-dragging={drag?.id === item.id || undefined} data-drop={drag?.over?.targetId === item.id ? drag.over.position : undefined}>
            {editing ? <div className="queued-edit-marker" role="status" aria-label="Editing queued message" title="Editing in the message box">
              <Icon name="edit" width={13} height={13} /><span>{editingLabel}</span>
            </div> : <div className="queued-row">
              <div className="queued-message" draggable={draggable} tabIndex={hasPeers ? 0 : undefined}
                title={draggable ? `${preview}\nDrag to reorder` : preview}
                aria-keyshortcuts={hasPeers ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                onDragStart={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (!draggable || queue.current.pending) { event.preventDefault(); return; }
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-pideck-queue-message', '');
                  dragSource.current = item.id;
                  setDrag({ id: item.id });
                }}
                onDragEnd={() => { if (dragSource.current === item.id) clearDrag(); }}
                onKeyDown={(event) => {
                  if (!draggable || queue.current.pending || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
                    || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                  event.preventDefault();
                  const direction = event.key === 'ArrowUp' ? 'up' : 'down';
                  const buttons = order?.props.children.filter(child => child.kind === 'button');
                  const action = buttons?.find(child => child.props.queue?.kind === 'move' && child.props.queue.direction === direction)?.props;
                  if (action?.queue?.kind !== 'move') return;
                  restore.current = { id: item.id, move: action.queue.drop };
                  action.onPress();
                }}>
                {delivery && <span className="queued-mode">{delivery}</span>}
                <span className="queued-preview">{preview}</span>
              </div>
              {actions && <QueueActions nodes={actions.props.children} />}
            </div>}
          </li>;
        })}
      </ol>
    </>}
    {notice && <div className="notice composer-notice" role="alert">
      <Icon name="alert" /><span>{noticeText?.props.children}</span>
      {dismiss && <button className="icon-button" type="button" aria-label={dismiss.label} onClick={dismiss.onPress}>
        <Icon name="close" />
      </button>}
    </div>}
  </div>;
}
