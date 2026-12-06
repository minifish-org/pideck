/** @jsxImportSource . */
import { Column, Row } from './jsx-runtime';
import type { UiNode } from './jsx-runtime';

export const workspaceSidebarSize = 26;

export function WorkspaceView({ navigation, conversation }: { navigation?: UiNode; conversation?: UiNode }) {
  return <Row variant="shell">
    <Column key="sidebar" variant="sidebar" size={workspaceSidebarSize} gap={1}>{navigation}</Column>
    <Column key="main" variant="main" grow>{conversation}</Column>
  </Row>;
}
