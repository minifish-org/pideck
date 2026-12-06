import { Fragment, type ReactNode } from 'react';
import type { UiNode } from '../ui/jsx-runtime';
import { WorkspaceView, workspaceSidebarSize } from '../ui/WorkspaceView';

export const desktopSidebarWidth = workspaceSidebarSize * 8;

export function DesktopWorkspaceLayout({ navigation, renderNavigation, conversation }: {
  navigation?: UiNode;
  renderNavigation: (navigation: UiNode | undefined) => ReactNode;
  conversation: ReactNode;
}) {
  const shell = WorkspaceView({ navigation });
  return <div className="app-body">{shell.kind === 'row' && shell.props.children.map(region => {
    if (region.kind !== 'column') return null;
    const content = region.props.children[0];
    return <Fragment key={region.key}>{region.props.variant === 'sidebar' ? renderNavigation(content) : conversation}</Fragment>;
  })}</div>;
}
