/** @jsxImportSource . */
import { Column, Row } from './jsx-runtime';
import type { UiNode } from './jsx-runtime';

export const workspaceSidebarSize = 26;
export const workspaceToolsSize = 56;

type WorkspacePlacement = 'hidden' | 'docked' | 'overlay';

export function workspacePlacement(open: boolean, dockable: boolean): WorkspacePlacement {
  if (!open) return 'hidden';
  return dockable ? 'docked' : 'overlay';
}

type NavigationPlacement = { wide: boolean; preferred: boolean; requested: boolean };

export function navigationPlacement({ wide, preferred, requested }: NavigationPlacement): WorkspacePlacement {
  return workspacePlacement(wide ? preferred : requested, wide);
}

export function toggleWorkspaceNavigation({ wide, preferred, requested }: NavigationPlacement) {
  return { preferred: wide ? !preferred : preferred, requested: wide ? requested : !requested };
}

export function toggleWorkspaceTools(open: boolean, dismissDrawer: () => void): boolean {
  dismissDrawer();
  return !open;
}

export function WorkspaceView({ header, navigation, conversation, tools, overlay }: {
  header?: UiNode;
  navigation?: UiNode;
  conversation?: UiNode;
  tools?: UiNode;
  overlay?: UiNode;
}) {
  return <Column variant="shell">
    {header}
    <Row key="body" grow>
      {navigation && <Column key="sidebar" variant="sidebar" size={workspaceSidebarSize} gap={1}>{navigation}</Column>}
      <Column key="main" variant="main" grow>{conversation}</Column>
      {tools && <Column key="tools" variant="tools" size={workspaceToolsSize}>{tools}</Column>}
      {overlay}
    </Row>
  </Column>;
}
