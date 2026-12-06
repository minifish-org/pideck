/** @jsxImportSource . */
import type { Project, Session } from '../shared/api';
import { Button, Column, Row, Text } from './jsx-runtime';

export function WorkspaceHeader({
  project, session, navigationVisible, navigationFocus, onToggleNavigation, onRenameSession,
  changesOpen, changesFocus, onToggleChanges, terminalOpen, onToggleTerminal, toolsDisabled, onSessionActions,
}: {
  project?: Pick<Project, 'name' | 'directory'>;
  session?: Pick<Session, 'title'>;
  navigationVisible: boolean;
  navigationFocus?: number;
  onToggleNavigation?: () => void;
  onRenameSession?: () => void;
  changesOpen?: boolean;
  changesFocus?: number;
  onToggleChanges?: () => void;
  terminalOpen?: boolean;
  onToggleTerminal?: () => void;
  toolsDisabled?: boolean;
  onSessionActions?: () => void;
}) {
  return <Row key="header" variant="header" gap={1}>
    {onToggleNavigation && <Button key="navigation-toggle" label={navigationVisible ? 'Hide sidebar' : 'Show sidebar'}
      compactLabel="≡" selected={navigationVisible} focusRequest={navigationFocus} onPress={onToggleNavigation} />}
    {!project && <Text key="brand" variant="title">Pideck</Text>}
    <Column key="title" grow>
      {project && session && !navigationVisible && <Text key="project-context" variant="hint">{project.name}</Text>}
      {session && onRenameSession
        ? <Button key="session-title" label={session.title} onPress={onRenameSession} />
        : project && <Text key="current-title" variant="title">{session?.title ?? project.name}</Text>}
    </Column>
    {onSessionActions && <Button key="session-actions" label="Session actions" compactLabel="…" onPress={onSessionActions} />}
    {onToggleChanges && <Button key="changes" label="Changes" selected={changesOpen} focusRequest={changesFocus}
      disabled={toolsDisabled} onPress={onToggleChanges} />}
    {onToggleTerminal && <Button key="terminal" label="Terminal" selected={terminalOpen} disabled={toolsDisabled} onPress={onToggleTerminal} />}
  </Row>;
}
