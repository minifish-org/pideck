import { useEffect, useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { Selection } from '../shared/api';
import type { UiNode } from '../ui/jsx-runtime';
import { createSessionDetails, maxCompactionInstructions } from '../ui/session-details';
import { SessionDetailsView } from '../ui/SessionDetailsView';
import { Icon } from './Icons';

type RowNode = Extract<UiNode, { kind: 'row' }>;

function rowText({ props: { children } }: RowNode) {
  const name = children.find(node => node.kind === 'column')?.props.children.filter(node => node.kind === 'text') ?? [];
  const values = children.filter(node => node.kind === 'text').map(node => node.props.children);
  return [name[0]?.props.children, ...values, name[1]?.props.children];
}

function UsageTable({ rows }: { rows: RowNode[] }) {
  const head = rows.find(row => row.props.sessionDetails?.area === 'table-head');
  const total = rows.find(row => row.props.sessionDetails?.area === 'usage-row' && row.props.sessionDetails.kind === 'total');
  function renderRow(row: RowNode) {
    const [name, tokens, cost, kind] = rowText(row);
    return <tr key={row.key}><th scope="row">{name}{kind && <small>{kind}</small>}</th><td>{tokens}</td><td>{cost}</td></tr>;
  }
  return <div className="session-usage-table"><table>
    {head && <thead><tr>{rowText(head).slice(0, 3).map((label, index) =>
      <th key={index} scope="col">{label}</th>)}</tr></thead>}
    <tbody>{rows.filter(row => row !== head && row !== total).map(renderRow)}</tbody>
    {total && <tfoot>{renderRow(total)}</tfoot>}
  </table></div>;
}

export function SessionDetails({ selection, name, trigger, onClose }: {
  selection: Selection;
  name: string;
  trigger: HTMLButtonElement;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const details = useMemo(() => createSessionDetails(window.pideck, selection), [selection.projectId, selection.sessionId]);
  const state = useSyncExternalStore(details.subscribe, details.getState);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      if (element.open) element.close();
      if (trigger.isConnected && !trigger.closest('[hidden], [inert]')) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);

  useEffect(() => {
    void details.open();
    return details.close;
  }, [details]);

  const tree = SessionDetailsView({ name, state, details, onClose });
  const sections = tree.kind === 'column' ? tree.props.children : [];
  const header = sections.filter(node => node.kind === 'row').find(node => node.props.sessionDetails?.area === 'heading');
  const title = header?.props.children.find(node => node.kind === 'column')?.props.children.find(node => node.kind === 'text');
  const close = header?.props.children.find(node => node.kind === 'button')?.props;
  const sessionName = sections.find(node => node.kind === 'text');
  const columns = sections.filter(node => node.kind === 'column');
  const usage = columns.find(node => node.props.sessionDetails?.area === 'usage')?.props.children ?? [];
  const usageTitle = usage.find(node => node.kind === 'text');
  const usageState = usage.find(node => node.kind === 'row');
  const usageMode = usageState?.props.sessionDetails;
  const usageMessage = usageState?.props.children.find(node => node.kind === 'text')
    ?? usageState?.props.children.find(node => node.kind === 'column')?.props.children.find(node => node.kind === 'text');
  const retry = usageState?.props.children.find(node => node.kind === 'button')?.props;
  const table = usage.filter(node => node.kind === 'column').find(node => node.props.sessionDetails?.area === 'table');
  const compaction = columns.find(node => node.props.sessionDetails?.area === 'compaction')?.props.children ?? [];
  const [compactTitle, compactDescription, compactError] = compaction.filter(node => node.kind === 'text');
  const field = compaction.find(node => node.kind === 'textarea')?.props;
  const controls = compaction.filter(node => node.kind === 'column').find(node => node.props.sessionDetails?.area === 'actions')?.props.children;
  const compact = controls?.find(node => node.kind === 'button')?.props;
  const outcome = controls?.find(node => node.kind === 'text');

  return <dialog ref={dialog} className="settings-dialog session-details-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); close?.onPress(); }}>
    <header className="dialog-heading">
      <h2 id={heading}>{title?.props.children}</h2>
      {close && <button type="button" className="icon-button" aria-label={close.label} onClick={close.onPress} autoFocus>
        <Icon name="close" />
      </button>}
    </header>
    <p className="session-details-name">{sessionName?.props.children}</p>
    <section className="session-details-section" aria-label="Session usage">
      <h3>{usageTitle?.props.children}</h3>
      {usageMode?.area === 'usage-state' && (usageMode.state === 'error'
        ? <p className="dialog-error" role="alert">{usageMessage?.props.children} {retry && <button type="button" className="inline-action"
          onClick={retry.onPress}>{retry.label}</button>}</p>
        : <p role={usageMode.state === 'loading' ? 'status' : undefined}>{usageMessage?.props.children}</p>)}
      {table && <UsageTable rows={table.props.children.filter(node => node.kind === 'row')} />}
    </section>
    <form className="session-details-section settings-fields" onSubmit={event => {
      event.preventDefault();
      field?.onSubmit();
    }}>
      <h3>{compactTitle?.props.children}</h3>
      <p>{compactDescription?.props.children}</p>
      {field && <label>{field.label}<textarea rows={2} maxLength={maxCompactionInstructions} value={field.value} disabled={field.readOnly}
        onChange={event => field.onChange(event.currentTarget.value)} /></label>}
      <div className="session-compaction-actions">
        {compact && <button className="button" type="submit" disabled={compact.disabled}>{compact.label}</button>}
        {outcome && <p role="status">{outcome.props.children}</p>}
      </div>
      {compactError && <p className="dialog-error" role="alert">{compactError.props.children}</p>}
    </form>
  </dialog>;
}
