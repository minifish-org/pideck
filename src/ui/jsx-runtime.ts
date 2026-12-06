import type { ChatImage, ChatMessage, ImageInput } from "../shared/api";
import type { MessageDisclosure, MessageView } from "./message-view";
import type { runPresentation } from "./chat-actions";
import type { RunTiming } from "./chat";
import type { ModelPickerAction, ModelPickerRegion } from "./ModelPickerView";
import type { QueueAction, QueueRegion } from "./QueuedMessagesView";
import type { SessionDetailsRegion } from "./SessionDetailsView";
import type { NavigationAction, NavigationRegion } from "./WorkspaceNavigation";
import type { ReviewAction, ReviewRegion, ReviewText } from "./ReviewView";

export type ChatOutletName = "queued" | "notice" | "model" | "status";

type ChatLayout =
  | { area: "conversation"; empty: boolean }
  | { area: "connection"; alert: boolean }
  | { area: "thread" | "welcome" | "history-error" | "jump" | "composer" | "controls" | "actions" | "status" }
  | { area: "outlet"; name: ChatOutletName }
  | { area: "turn"; role: ChatMessage["role"] }
  | { area: "message"; view: MessageView }
  | { area: "tool"; open: boolean; expanded?: boolean; onReveal?: () => void }
  | { area: "footer"; assistant: boolean; timestamp?: number; toolOnly: boolean }
  | { area: "form"; onSubmit: () => void; onCancelEdit?: () => void }
  | { area: "run"; state: ReturnType<typeof runPresentation>["runState"]; active?: boolean; error?: boolean;
      pending?: boolean; cancelScope?: string };

export interface LayoutProps {
  children: UiNode[];
  attachments?: { group: "list"; label: string } | { group: "item" } | { group: "recovery" };
  chat?: ChatLayout;
  modelPicker?: ModelPickerRegion;
  queue?: QueueRegion;
  sessionDetails?: SessionDetailsRegion;
  navigation?: NavigationRegion;
  review?: ReviewRegion;
  messageBlock?: MessageDisclosure;
  size?: number;
  grow?: boolean;
  gap?: number;
  variant?: "shell" | "sidebar" | "main" | "tools" | "header" | "composer" | "message" | "user-message" | "tool" | "transcript";
}

interface TextProps {
  children: string;
  clock?: RunTiming;
  chatRole?: "heading" | "welcome-hint" | "message-author" | "message-error" | "tool-output" | "tool-patch" |
    "run-status" | "run-detail" | "run-scope" | "input-hint";
  queueRole?: "delivery" | "preview" | "editing" | "heading" | "count" | "error" | "empty";
  variant?: "title" | "label" | "muted" | "accent" | "status" | "hint";
  review?: ReviewText;
}

interface ScrollAreaProps {
  children: UiNode[];
  grow?: boolean;
  label: string;
  followEnd?: boolean;
  scrollToEnd?: number;
  chat?: { empty: boolean };
}

export interface DialogProps {
  children: UiNode[];
  title?: string;
  placement?: "center" | "navigation";
  onClose: () => boolean | void;
}

export interface ButtonProps {
  label: string;
  compactLabel?: string;
  focusRequest?: number;
  onPress: () => void;
  attachmentAction?: "choose" | "manage" | "remove" | "restore" | "discard";
  navigation?: NavigationAction;
  review?: ReviewAction;
  modelPicker?: ModelPickerAction;
  queue?: QueueAction;
  variant?: "session" | "primary" | "disclosure";
  chatAction?: "history" | "latest" | "reconnect" | "tool-toggle" | "tool-cancel" | "tool-review" |
    "copy" | "fork" | "stop" | "continue" | "send" | "save-edit" | "cancel-edit";
  selected?: boolean;
  disabled?: boolean;
  pending?: boolean;
}

export interface TextareaProps {
  label: string;
  value: string;
  maxLength?: number;
  placeholder?: string;
  focusRequest?: number;
  modelSearchReady?: boolean;
  onChange: (value: string) => void;
  readOnly?: boolean;
  onSubmit: () => void;
}

export interface Element<Kind, Props> {
  kind: Kind;
  key?: string | number;
  props: Props;
}

export interface ImageProps {
  image: ChatImage;
  load?: () => Promise<ImageInput>;
  alt: string;
  attachmentName?: string;
}

export interface MarkdownProps {
  value: string;
  loadImage?: (href: string) => Promise<ImageInput>;
}

export type UiNode =
  | Element<"row", LayoutProps>
  | Element<"column", LayoutProps>
  | Element<"text", TextProps>
  | Element<"markdown", MarkdownProps>
  | Element<"image", ImageProps>
  | Element<"scrollarea", ScrollAreaProps>
  | Element<"dialog", DialogProps>
  | Element<"button", ButtonProps>
  | Element<"input", TextareaProps>
  | Element<"textarea", TextareaProps>;

type Child = UiNode | readonly Child[] | "" | false | null | undefined;
type WithChildren<Props> = Omit<Props, "children"> & { children?: Child };

function childrenOf(child: Child): UiNode[] {
  if (!child) return [];
  return "kind" in child ? [child] : child.flatMap(childrenOf);
}

export const Row = (props: WithChildren<LayoutProps>): UiNode => ({
  kind: "row", props: { ...props, children: childrenOf(props.children) },
});
export const Column = (props: WithChildren<LayoutProps>): UiNode => ({
  kind: "column", props: { ...props, children: childrenOf(props.children) },
});
export const Text = (props: TextProps): UiNode => ({ kind: "text", props });
export const Markdown = (props: MarkdownProps): UiNode => ({ kind: "markdown", props });
export const Image = (props: ImageProps): UiNode => ({ kind: "image", props });
export const ScrollArea = (props: WithChildren<ScrollAreaProps>): UiNode => ({
  kind: "scrollarea", props: { ...props, children: childrenOf(props.children) },
});
export const Dialog = (props: WithChildren<DialogProps>): UiNode => ({
  kind: "dialog", props: { ...props, children: childrenOf(props.children) },
});
export const Button = (props: ButtonProps): UiNode => ({ kind: "button", props });
export const Input = (props: TextareaProps): Element<"input", TextareaProps> => ({ kind: "input", props });
export const Textarea = (props: TextareaProps): Element<"textarea", TextareaProps> => ({ kind: "textarea", props });

export function jsx<Props>(component: (props: Props) => UiNode, props: Props, key?: string | number): UiNode {
  const node = component(props);
  return key === undefined ? node : { ...node, key };
}

export const jsxs = jsx;

export namespace JSX {
  export type Element = UiNode;
  export interface IntrinsicAttributes { key?: string | number }
  export interface ElementChildrenAttribute { children: unknown }
}
