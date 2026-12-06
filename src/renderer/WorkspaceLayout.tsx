import { Fragment, type ReactNode } from 'react';
import { workspaceRegions, workspaceSidebarSize } from '../ui/WorkspaceLayout';

export const desktopSidebarWidth = workspaceSidebarSize * 8;

export function DesktopWorkspaceLayout({ navigation, conversation }: {
  navigation: ReactNode;
  conversation: ReactNode;
}) {
  return <div className="app-body">{workspaceRegions(navigation, conversation).map(({ region, content }) =>
    <Fragment key={region}>{content}</Fragment>)}</div>;
}
