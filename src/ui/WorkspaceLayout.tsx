/** @jsxImportSource . */
import { Column, Row } from "./jsx-runtime";
import type { UiNode } from "./jsx-runtime";

export const workspaceSidebarSize = 26;

export function workspaceRegions<Content>(navigation: Content, conversation: Content) {
  return [
    { region: "sidebar", content: navigation, size: workspaceSidebarSize, gap: 1 },
    { region: "main", content: conversation, grow: true },
  ] as const;
}

export function WorkspaceLayout({ navigation, conversation }: { navigation: UiNode; conversation: UiNode }) {
  return (
    <Row variant="shell">
      {workspaceRegions(navigation, conversation).map(region => (
        <Column key={region.region} variant={region.region}
          size={"size" in region ? region.size : undefined}
          gap={"gap" in region ? region.gap : undefined}
          grow={"grow" in region ? region.grow : undefined}>
          {region.content}
        </Column>
      ))}
    </Row>
  );
}
