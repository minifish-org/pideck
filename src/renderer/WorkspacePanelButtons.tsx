import { Icon } from './Icons';
import type { ButtonProps } from '../ui/jsx-runtime';

export function WorkspacePanelButtons({ changes, terminal, changesShortcut, terminalShortcut }: {
  changes: ButtonProps;
  terminal: ButtonProps;
  changesShortcut: string;
  terminalShortcut: string;
}) {
  return <div className="title-panels" role="group" aria-label="Workspace panels">
    <button className="icon-button panel-toggle" id="toggle-review" type="button" aria-label={changes.label}
      title={`${changes.selected ? 'Hide changes' : 'Show project changes'} (${changesShortcut})`}
      aria-pressed={changes.selected} aria-controls={changes.selected ? 'review-panel' : undefined}
      disabled={changes.disabled} onClick={changes.onPress}><Icon name="diff" /></button>
    <button className="icon-button panel-toggle" id="toggle-terminal" type="button" aria-label={terminal.label}
      title={`${terminal.selected ? 'Hide terminal' : 'Show terminal'} (${terminalShortcut})`}
      aria-pressed={terminal.selected} aria-controls={terminal.selected ? 'workspace-terminal' : undefined}
      disabled={terminal.disabled} onClick={terminal.onPress}><Icon name="terminal" /></button>
  </div>;
}
