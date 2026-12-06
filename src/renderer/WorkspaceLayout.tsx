import { Fragment, type ReactNode } from 'react';
import { Column, type UiNode } from '../ui/jsx-runtime';
import { WorkspaceView, workspaceSidebarSize } from '../ui/WorkspaceView';

export const desktopSidebarWidth = workspaceSidebarSize * 8;

export function DesktopWorkspaceLayout({ header, navigation, renderHeader, renderNavigation, renderWorkspace, conversation, tools }: {
  header: UiNode;
  navigation?: UiNode;
  renderHeader: (header: UiNode) => ReactNode;
  renderNavigation: (navigation: UiNode | undefined) => ReactNode;
  renderWorkspace: (body: ReactNode) => ReactNode;
  conversation: ReactNode;
  tools: ReactNode;
}) {
  // Keep the desktop tool slot mounted so hidden terminals and review state survive.
  const shell = WorkspaceView({ header, navigation, tools: Column({ children: [] }) });
  if (shell.kind !== 'column') return null;
  const [title, body] = shell.props.children;
  if (!title || body?.kind !== 'row') return null;
  const sidebar = body.props.children.find(region => region.key === 'sidebar');
  return <>
    {renderHeader(title)}
    <div className="app-body">
      {renderNavigation(sidebar?.kind === 'column' ? sidebar.props.children[0] : undefined)}
      {renderWorkspace(body.props.children.map(region => {
        if (region.key === 'main') return <Fragment key={region.key}>{conversation}</Fragment>;
        if (region.key === 'tools') return <Fragment key={region.key}>{tools}</Fragment>;
        return null;
      }))}
    </div>
  </>;
}
