import type { KeyboardEventHandler, ReactNode } from 'react';
import type { UiNode } from '../ui/jsx-runtime';
import { Icon } from './Icons';
import { WorkspacePanelButtons } from './WorkspacePanelButtons';

export function DesktopWorkspaceHeader({ tree, directory, renameInput, navigationShortcut, changesShortcut, terminalShortcut, onKeyDown }: {
  tree: UiNode;
  directory?: string;
  renameInput?: ReactNode;
  navigationShortcut: string;
  changesShortcut: string;
  terminalShortcut: string;
  onKeyDown: KeyboardEventHandler<HTMLElement>;
}) {
  if (tree.kind !== 'row') return null;
  const [brand, navigation, title, changes, terminal] = ['brand', 'navigation-toggle', 'title', 'changes', 'terminal']
    .map(key => tree.props.children.find(node => node.key === key));
  const titleParts = title?.kind === 'column' ? title.props.children : [];
  const [project, current] = ['project-context', 'current-title'].map(key => titleParts.find(node => node.key === key));
  const rename = titleParts.find(node => node.key === 'session-title');

  return <header className="titlebar" onKeyDown={onKeyDown}>
    <div className="titlebar-leading">
      {brand?.kind === 'text' && <div className="wordmark"><Icon name="mark" /> {brand.props.children}</div>}
      {navigation?.kind === 'button' && <button className="icon-button panel-toggle" id="toggle-navigation" type="button"
        aria-label={navigation.props.label} aria-controls={navigation.props.selected ? 'workspace-navigation' : undefined}
        title={`${navigation.props.label} (${navigationShortcut})`} aria-expanded={navigation.props.selected}
        onClick={navigation.props.onPress}><Icon name="sidebar" /></button>}
    </div>
    <div className="titlebar-content">
      <div className="title-context">
        {(rename || current) && <div className="workspace-title">
          {project?.kind === 'text' && <span className="workspace-title-project" title={directory}>{project.props.children}</span>}
          {rename?.kind === 'button' && (renameInput || <button type="button" className="workspace-title-current session-title-button"
            id="rename-current-session" title={`Rename session “${rename.props.label}”`} aria-label={`Rename session ${rename.props.label}`}
            onClick={rename.props.onPress}>{rename.props.label}</button>)}
          {current?.kind === 'text' && <span className="workspace-title-current" title={directory}>{current.props.children}</span>}
        </div>}
      </div>
      {changes?.kind === 'button' && terminal?.kind === 'button' && <WorkspacePanelButtons changes={changes.props}
        terminal={terminal.props} changesShortcut={changesShortcut} terminalShortcut={terminalShortcut} />}
    </div>
  </header>;
}
