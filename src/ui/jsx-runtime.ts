import type { ChatImage, ImageInput } from "../shared/api";
import type { MessageDisclosure } from "./message-view";

export interface LayoutProps {
  children: UiNode[];
  messageBlock?: MessageDisclosure;
  size?: number;
  grow?: boolean;
  gap?: number;
  variant?: "shell" | "sidebar" | "main" | "header" | "composer" | "message" | "user-message" | "transcript";
}

interface TextProps {
  children: string;
  variant?: "title" | "label" | "muted" | "accent" | "status" | "hint";
}

interface ScrollAreaProps {
  children: UiNode[];
  grow?: boolean;
  label: string;
  followEnd?: boolean;
}

export interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: "session" | "primary";
  selected?: boolean;
  disabled?: boolean;
}

export interface TextareaProps {
  label: string;
  value: string;
  placeholder?: string;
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
  | Element<"button", ButtonProps>
  | Element<"textarea", TextareaProps>;

type Child = UiNode | readonly Child[] | false | null | undefined;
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
export const Button = (props: ButtonProps): UiNode => ({ kind: "button", props });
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
