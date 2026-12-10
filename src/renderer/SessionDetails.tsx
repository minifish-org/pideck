import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Commands, Selection, SessionUsageItem } from '../shared/api';
import { readableError } from './conversation';
import { Icon } from './Icons';

const tokens = new Intl.NumberFormat();
const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const compactionMessages: Record<Commands['chat:compact'][1], string> = {
  compacted: 'Context compacted.',
  nothing: 'There are no earlier messages to compact yet.',
  stale: 'This summary was superseded by a newer context.',
  cancelled: 'Compaction stopped.',
};

export function SessionDetails({ selection, name, trigger, onClose }: {
  selection: Selection;
  name: string;
  trigger: HTMLButtonElement;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const heading = useId();
  const [usage, setUsage] = useState<SessionUsageItem[]>();
  const [usageError, setUsageError] = useState<string>();
  const [usageRevision, refreshUsage] = useState(0);
  const [instructions, setInstructions] = useState('');
  const [compacting, setCompacting] = useState(false);
  const [result, setResult] = useState<Commands['chat:compact'][1]>();
  const [compactionError, setCompactionError] = useState<string>();

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      if (element.open) element.close();
      if (trigger.isConnected && !trigger.closest('[hidden], [inert]')) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);

  useEffect(() => {
    let active = true;
    setUsageError(undefined);
    void window.pideck.invoke('session:usage', selection).then(rows => {
      if (active) setUsage(rows);
    }).catch(cause => {
      if (active) setUsageError(readableError(cause));
    });
    return () => { active = false; };
  }, [selection, usageRevision]);

  async function compact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setCompacting(true);
    setResult(undefined);
    setCompactionError(undefined);
    try {
      const outcome = await window.pideck.invoke('chat:compact', { ...selection, instructions: instructions.trim() || undefined });
      setResult(outcome);
    } catch (cause) {
      setCompactionError(readableError(cause));
    } finally {
      pending.current = false;
      setCompacting(false);
      refreshUsage(value => value + 1);
    }
  }

  return <dialog ref={dialog} className="settings-dialog session-details-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="dialog-heading">
      <h2 id={heading}>Session details</h2>
      <button type="button" className="icon-button" aria-label="Close session details" onClick={onClose} autoFocus>
        <Icon name="close" />
      </button>
    </header>
    <p className="session-details-name">{name}</p>
    <section className="session-details-section" aria-label="Session usage">
      <h3>Usage</h3>
      {usageError ? <p className="dialog-error" role="alert">{usageError} <button type="button" className="inline-action"
        onClick={() => refreshUsage(value => value + 1)}>Retry</button></p>
        : !usage ? <p role="status">Loading usage…</p>
        : !usage.length ? <p>No usage recorded yet.</p>
        : <div className="session-usage-table"><table>
          <thead><tr><th scope="col">Model or tool</th><th scope="col">Tokens</th><th scope="col">Estimated cost</th></tr></thead>
          <tbody>{usage.map(item => <tr key={`${item.kind}:${item.name}`}>
            <th scope="row">{item.name}{item.kind === 'tool' && <small>Tool</small>}</th>
            <td>{tokens.format(item.tokens)}</td><td>{dollars.format(item.estimatedUsd)}</td>
          </tr>)}</tbody>
          <tfoot><tr><th scope="row">Total</th><td>{tokens.format(usage.reduce((sum, item) => sum + item.tokens, 0))}</td>
            <td>{dollars.format(usage.reduce((sum, item) => sum + item.estimatedUsd, 0))}</td></tr></tfoot>
        </table></div>}
    </section>
    <form className="session-details-section settings-fields" onSubmit={compact}>
      <h3>Compact context</h3>
      <p>Summarize earlier messages for the model. Your full history stays available.</p>
      <label>Summary focus (optional)<textarea rows={2} maxLength={2000} value={instructions} disabled={compacting}
        onChange={event => setInstructions(event.currentTarget.value)} /></label>
      <div className="session-compaction-actions">
        <button className="button" type="submit" disabled={compacting}>{compacting ? 'Compacting…' : 'Compact context'}</button>
        {result && <p role="status">{compactionMessages[result]}</p>}
      </div>
      {compactionError && <p className="dialog-error" role="alert">{compactionError}</p>}
    </form>
  </dialog>;
}
