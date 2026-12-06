import {
  center,
  createCells,
  createImage,
  createMarkdown,
  definePrimitive,
  Dialog,
  drawImage,
  drawLines,
  Input,
  inset,
  matchesShortcut,
  split,
  text,
  Textarea,
  truncate,
  widthOf,
  wrap,
} from "tui";
import type { ChangeDetails, Frame, Image, PrimitiveContext, Rect, StyleInput } from "tui";
import type { ChatImage } from "../shared/api";
import { externalMessageUrl } from "../shared/message-links";
import { formatRunDuration } from "../ui/chat";
import { Column } from "../ui/jsx-runtime";
import type { ButtonProps, ImageProps, LayoutProps, UiNode } from "../ui/jsx-runtime";
import { decodeImage, localMarkdownImages, supportsImage } from "./images";
import { createTerminalScroll } from "./scroll";

type Preview = { kind: "loading" } | { kind: "ready"; image: Image } | { kind: "error" };
type TextProps = Extract<UiNode, { kind: "text" }>["props"];
type DialogNode = Extract<UiNode, { kind: "dialog" }>;
const textValue = (props: TextProps) => props.clock ? formatRunDuration(props.clock) : props.children;
const flowChildren = (children: UiNode[]) => children.filter((child) => child.kind !== "dialog");

const Button = definePrimitive({
  name: "button",
  state: (_context: PrimitiveContext<ButtonProps & { id: string }>) => null,
  api: () => null,
  slots: (slot, Root) => ({
    Root,
    Action: slot("action", {
      focusable: true,
      keys: (key, { props }) => {
        if (!matchesShortcut(key, "enter") && !matchesShortcut(key, "space")) return false;
        props.onPress();
        return true;
      },
      press: ({ props }) => props.onPress(),
      draw: ({ frame, rect, props, focused }) => drawButton(frame, rect, props, focused),
    }),
  }),
});

function buttonLabel(props: ButtonProps, screenColumns: number) {
  if (screenColumns < 50 && props.compactLabel) return props.compactLabel;
  if (props.navigation?.kind === "new-session") return props.navigation.unsent ? "Draft" : "+";
  if (props.chatAction === "save-edit") return "Save";
  if (props.chatAction === "cancel-edit") return "Cancel";
  if (props.queue?.kind === "edit") return "Edit";
  if (props.queue?.kind === "steer") return "Steer";
  if (props.queue?.kind === "remove") return "Delete";
  if (props.queue?.kind === "dismiss") return "Dismiss";
  return props.label;
}

function drawButton(frame: Frame, rect: Rect, props: ButtonProps, focused = false) {
  const session = props.navigation?.kind === "session" && props.navigation;
  const label = props.navigation?.kind === "toggle" ? props.label.startsWith("Collapse") ? "▾" : "▸"
    : props.variant === "session"
    ? `${" ".repeat(session ? Math.min(session.depth + 1, 5) : 0)}${props.selected ? "▸" : "›"} ${props.label}${session && session.status ? " ·" : ""}`
    : props.variant === "disclosure" ? `[${props.selected ? "−" : "+"}] ${props.label}`
    : `[ ${truncate(buttonLabel(props, frame.cells.columns), Math.max(0, rect.columns - 4))} ]`;
  const style = props.disabled ? frame.theme.muted : focused ? frame.theme.highlight
    : props.selected || props.variant === "primary" || props.variant === "disclosure" ? frame.theme.primary : {};
  const y = rect.y + Math.floor((rect.rows - 1) / 2);
  text(frame, rect.x, y, truncate(label, rect.columns), style, rect);
}

function visible(rect: Rect, clip: Rect): Rect {
  const y = Math.max(rect.y, clip.y);
  return {
    x: rect.x,
    y,
    columns: rect.columns,
    rows: Math.max(0, Math.min(rect.y + rect.rows, clip.y + clip.rows) - y),
  };
}

function inner(rect: Rect, variant?: LayoutProps["variant"]): Rect {
  if (variant === "shell") return inset(rect, [rect.rows < 18 ? 0 : 1, rect.columns < 50 ? 1 : 2]);
  if (variant === "sidebar") return { ...rect, columns: Math.max(0, rect.columns - 2) };
  if (variant === "tools") return { ...rect, x: rect.x + 2, columns: Math.max(0, rect.columns - 2) };
  if (variant === "main" && rect.columns > 42) return { ...rect, x: rect.x + 1, columns: rect.columns - 1 };
  if (variant === "composer") return { ...rect, y: rect.y + 1, rows: Math.max(0, rect.rows - 1) };
  if (variant === "user-message" || variant === "message" || variant === "tool") {
    return { ...rect, x: rect.x + 2, columns: Math.max(0, rect.columns - 2) };
  }
  return rect;
}

function imageSize(image: Image, columns: number) {
  const width = Math.min(columns, 42, image.width, Math.ceil(32 * image.width / image.height));
  const rows = Math.round(width * image.height / image.width / 2);
  return { columns: width, rows: Math.max(1, Math.min(16, rows)) };
}

function sizeInColumns(node: UiNode, available: number, screenColumns: number): number {
  switch (node.kind) {
    case "row": {
      const { size, gap = 0 } = node.props;
      const children = flowChildren(node.props.children);
      return size ?? children.reduce((total, child) => total + sizeInColumns(child, available, screenColumns), 0)
        + gap * Math.max(0, children.length - 1);
    }
    case "column":
      if (node.props.variant === "sidebar" && node.props.size !== undefined) {
        return Math.min(node.props.size, Math.floor(available / 3));
      }
      return node.props.size ?? Math.max(1, ...node.props.children.map((child) => sizeInColumns(child, available, screenColumns)));
    case "button":
      if (node.props.navigation?.kind === "toggle") return 3;
      return widthOf(buttonLabel(node.props, screenColumns)) + (node.props.variant === "session" ? 2 : 4);
    case "text":
      return widthOf(textValue(node.props));
    case "dialog":
      return 0;
    default:
      return 1;
  }
}

function isFlexible(node: UiNode) {
  if (node.kind === "button") return node.props.navigation?.kind === "project";
  return (node.kind === "row" || node.kind === "column" || node.kind === "scrollarea") && node.props.grow;
}

function drawClippedImage(frame: Frame, rect: Rect, clip: Rect, image: Image) {
  const shown = visible(rect, clip);
  if (!shown.rows) return;
  if (shown.rows === rect.rows) {
    drawImage(frame, rect, image);
    return;
  }

  // Fit at the original size, then carry only the visible rows into the viewport.
  // Sharing the cluster table also keeps native Kitty placeholder indexes valid.
  const scratch = createCells(rect.columns, rect.rows);
  scratch.clusters = frame.cells.clusters;
  drawImage({ ...frame, cells: scratch }, { ...rect, x: 0, y: 0 }, image);
  for (let y = shown.y; y < shown.y + shown.rows; y++) {
    const start = (y - rect.y) * rect.columns;
    const end = start + rect.columns;
    const target = y * frame.cells.columns + rect.x;
    frame.cells.chars.set(scratch.chars.subarray(start, end), target);
    frame.cells.styles.set(scratch.styles.subarray(start, end), target);
    frame.cells.widths.set(scratch.widths.subarray(start, end), target);
  }
}

export function createTerminalView(read: (columns: number) => UiNode): (frame: Frame) => void {
  const scroll = createTerminalScroll();
  const resources = new WeakMap<Frame["styles"], {
    markdown: ReturnType<typeof createMarkdown>;
    previews: WeakMap<ChatImage, Preview>;
    markdownImages: Map<string, ReturnType<typeof localMarkdownImages>>;
    replySources: Map<string, ChatImage>;
    focusRequest?: { value: number; target: string };
  }>();

  return (frame) => {
    if (frame.rect.columns < 36 || frame.rect.rows < 12) {
      text(frame, 0, 0, "Resize terminal (36 × 12 minimum)", frame.theme.muted);
      scroll.capture(frame);
      return;
    }

    let cache = resources.get(frame.styles);
    if (!cache) {
      const styles = {
        ...frame.styles,
        style: (input: StyleInput) => frame.styles.style(input.link
          ? { ...input, link: externalMessageUrl(input.link)?.href }
          : input),
      };
      cache = {
        markdown: createMarkdown(styles, frame.theme), previews: new WeakMap(),
        markdownImages: new Map(), replySources: new Map(),
      };
      resources.set(frame.styles, cache);
    }
    const renderCache = cache;
    const { markdown: { lines: layoutMarkdown }, previews, markdownImages, replySources } = renderCache;
    const visibleReplySources = new Map<string, ChatImage>();
    const inputRows = frame.rect.rows < 16 ? 1 : frame.rect.rows < 20 ? 2 : 3;
    const focusRequests: { request: number; target: Frame["focusables"][number] }[] = [];
    let dialog: { node: DialogNode; rect: Rect; id: string } | undefined;

    function withReplyImages(node: UiNode, id: string): UiNode {
      if (node.kind === "column" || node.kind === "row" || node.kind === "scrollarea" || node.kind === "dialog") {
        const children = node.props.children.map((child, index) => withReplyImages(child, `${id}/${child.key ?? index}`));
        const copy = { ...node };
        copy.props = { ...node.props, children };
        return copy;
      }
      if (node.kind !== "markdown") return node;
      const { value, loadImage } = node.props;
      if (!loadImage || !value.includes("![")) return node;

      let links = markdownImages.get(value);
      if (!links) {
        if (markdownImages.size >= 256) markdownImages.clear();
        links = localMarkdownImages(value);
        markdownImages.set(value, links);
      }
      if (!links.length) return node;

      const children: UiNode[] = [node];
      for (const { href, alt } of links) {
        const key = JSON.stringify([id, href]);
        const image = replySources.get(key) ?? { data: "", mimeType: "" };
        visibleReplySources.set(key, image);
        children.push({ kind: "image", key, props: { image, alt, load: () => loadImage(href) } });
      }
      return { kind: "column", key: node.key, props: { children, gap: 1 } };
    }

    function textLines(props: TextProps, columns: number): string[] {
      const { variant } = props;
      const children = textValue(props);
      if (variant === "hint") return [truncate(children, columns)];
      const lines = wrap(children, columns);
      if (variant === "title" || variant === "status") {
        const limit = frame.rect.rows < 18 ? 1 : 2;
        if (lines.length > limit) return [...lines.slice(0, limit - 1), truncate(`${lines[limit - 1]}…`, columns)];
      }
      return lines;
    }

    function requestPreview({ image, load }: ImageProps) {
      if (previews.get(image)?.kind === "loading") return;
      previews.set(image, { kind: "loading" });
      void Promise.resolve().then(async () => {
        const source = image.data ? image : await load?.();
        if (!source) throw new Error("Image data is unavailable.");
        const { pixels, width, height } = decodeImage(source);
        previews.set(image, { kind: "ready", image: createImage(pixels, width, height) });
      }).catch(() => {
        previews.set(image, { kind: "error" });
      }).finally(frame.redraw);
    }

    function requestFocus(request: number | undefined, index: number) {
      const target = frame.focusables[index];
      if (request !== undefined && target) focusRequests.push({ request, target });
    }

    function applyFocus() {
      let next: (typeof focusRequests)[number] | undefined;
      for (const candidate of focusRequests) {
        if (frame.traps.length && !candidate.target.trapped) continue;
        if (!next || candidate.request >= next.request) next = candidate;
      }
      if (!next) return;
      // tui 0.2.1 exposes the registered native part but has no imperative focus setter.
      const { request, target } = next;
      const previous = renderCache.focusRequest;
      if (previous && (request < previous.value || request === previous.value && target.id === previous.target)) return;
      renderCache.focusRequest = { value: request, target: target.id };
      if (frame.focused !== target.id) {
        frame.focused = target.id;
        frame.redraw();
      }
    }

    function renderButton(props: ButtonProps, rect: Rect, id: string) {
      if (props.disabled) {
        drawButton(frame, rect, props);
      } else {
        const index = frame.focusables.length;
        Button.Root(frame, { ...props, id }, (button) => {
          Button.Action(button, rect, null, { value: id, label: props.label });
        });
        requestFocus(props.focusRequest, index);
      }
    }

    function sizeInRows(node: UiNode, columns: number): number {
      if ((node.kind === "row" || node.kind === "column") && node.props.size !== undefined) {
        return node.props.size;
      }
      return intrinsicHeight(node, columns);
    }

    function intrinsicHeight(node: UiNode, columns: number): number {
      switch (node.kind) {
        case "row": {
          const { gap, variant } = node.props;
          const children = flowChildren(node.props.children);
          const box = inner({ x: 0, y: 0, columns, rows: 1 }, variant);
          const slots = split(box, "columns", children.map((child) => isFlexible(child) ? -1 : sizeInColumns(child, box.columns, frame.cells.columns)), gap);
          return Math.max(1, ...children.map((child, index) => intrinsicHeight(child, slots[index].columns)));
        }
        case "column": {
          const { gap = 0, variant } = node.props;
          const children = flowChildren(node.props.children);
          const box = inner({ x: 0, y: 0, columns, rows: 1 }, variant);
          return children.reduce((sum, child) => sum + sizeInRows(child, box.columns), 0)
            + gap * Math.max(0, children.length - 1) + (variant === "composer" ? 1 : 0);
        }
        case "text":
          return Math.max(1, textLines(node.props, columns).length);
        case "markdown":
          return layoutMarkdown(node.props.value, columns).length;
        case "image": {
          if (node.props.attachmentName) return 1;
          const preview = previews.get(node.props.image);
          return preview?.kind === "ready" ? imageSize(preview.image, columns).rows : 1;
        }
        case "textarea":
          return inputRows;
        case "scrollarea":
          return 5;
        case "dialog":
          return 0;
        case "input":
        case "button":
          return 1;
      }
    }

    function render(node: UiNode, rect: Rect, clip: Rect, id: string) {
      const shown = visible(rect, clip);
      if (shown.rows === 0 || rect.columns === 0) return;

      switch (node.kind) {
        case "row":
        case "column": {
          const { variant } = node.props;
          const children = flowChildren(node.props.children);
          const gap = node.props.gap ?? (variant === "main" && frame.rect.rows >= 24 ? 1 : 0);
          const box = inner(rect, variant);
          if (variant === "composer" && shown.y === rect.y) {
            const label = "─ Message ";
            const rule = label + "─".repeat(Math.max(0, rect.columns - label.length));
            text(frame, rect.x, rect.y, rule, frame.theme.muted, shown);
            text(frame, rect.x + 2, rect.y, "Message", frame.theme.heading, shown);
          } else if (variant === "sidebar" || variant === "tools" || variant === "user-message" || variant === "message" || variant === "tool") {
            const x = variant === "sidebar" ? rect.x + rect.columns - 1 : rect.x;
            const marker = variant === "user-message" ? "▌" : "│";
            const style = variant === "user-message" ? frame.theme.primary : frame.theme.muted;
            for (let y = shown.y; y < shown.y + shown.rows; y++) {
              text(frame, x, y, marker, style, shown);
            }
          }
          const row = node.kind === "row";
          const childrenRects = split(box, row ? "columns" : "rows", children.map((child) => {
            if (isFlexible(child)) return -1;
            return row ? sizeInColumns(child, box.columns, frame.cells.columns) : sizeInRows(child, box.columns);
          }), gap);
          children.forEach((child, index) => render(child, childrenRects[index], shown, `${id}/${child.key ?? index}`));
          for (const child of node.props.children) {
            if (child.kind === "dialog") render(child, box, shown, `${id}/${child.key ?? "dialog"}`);
          }
          break;
        }
        case "text": {
          const styles: Record<string, StyleInput> = {
            title: frame.theme.heading,
            label: frame.theme.heading,
            muted: frame.theme.muted,
            hint: frame.theme.muted,
            accent: frame.theme.primary,
            status: frame.theme.primary,
          };
          const lines = textLines(node.props, rect.columns);
          const style = styles[node.props.variant ?? ""];
          for (let y = shown.y; y < shown.y + shown.rows; y++) {
            text(frame, rect.x, y, lines[y - rect.y] ?? "", style, shown);
          }
          break;
        }
        case "markdown":
          drawLines(frame, shown, layoutMarkdown(node.props.value, rect.columns), shown.y - rect.y);
          break;
        case "image": {
          const { image, load, alt, attachmentName } = node.props;
          if (attachmentName) {
            text(frame, rect.x, rect.y, truncate(attachmentName, rect.columns), frame.theme.muted, shown);
            break;
          }
          const preview = previews.get(image);
          if (preview?.kind === "ready") {
            drawClippedImage(frame, { ...rect, ...imageSize(preview.image, rect.columns) }, shown, preview.image);
          } else if (preview?.kind === "error" || (image.mimeType && !supportsImage(image.mimeType))) {
            text(frame, shown.x, shown.y, `${alt} · Open in desktop`, frame.theme.muted, shown);
          } else if (!preview && !image.data && load) {
            renderButton({ label: `Preview ${alt.toLowerCase()}`, onPress: () => requestPreview(node.props) }, shown, id);
          } else if (preview?.kind === "loading" || image.data) {
            if (!preview) requestPreview(node.props);
            text(frame, shown.x, shown.y, `Loading ${alt.toLowerCase()}…`, frame.theme.muted, shown);
          } else {
            text(frame, shown.x, shown.y, alt, frame.theme.muted, shown);
          }
          break;
        }
        case "scrollarea": {
          const { children, label, followEnd, scrollToEnd } = node.props;
          // Reserve the scrollbar column even before overflow, so wrapping stays stable.
          const gutter = rect.columns > 3 ? 2 : 0;
          const columns = Math.max(1, rect.columns - gutter - 1);
          const heights = children.map((child) => sizeInRows(child, columns));
          const total = heights.reduce((sum, rows) => sum + rows, 0);
          scroll.draw(frame, shown, { id, label, total, followEnd, scrollToEnd }, (offset, focused) => {
            const clip = { ...shown, x: rect.x + gutter, columns };
            if (focused && gutter) text(frame, rect.x, shown.y, "›", frame.theme.primary, shown);
            const body = { ...clip, y: shown.y - offset, rows: total };
            const childRects = split(body, "rows", heights);
            children.forEach((child, index) => render(child, childRects[index], clip, `${id}/${child.key ?? index}`));
          });
          break;
        }
        case "button":
          renderButton(node.props, shown, id);
          break;
        case "dialog":
          dialog = { node, rect: shown, id };
          break;
        case "textarea":
        case "input": {
          const { label, value, maxLength, placeholder, onChange, onSubmit, readOnly, focusRequest } = node.props;
          const field = shown.columns > 2 ? { ...shown, x: shown.x + 2, columns: shown.columns - 2 } : shown;
          const fieldIndex = frame.focusables.length;
          const props = {
            id, label, value, placeholder,
            onValueChange: (next: string, change: ChangeDetails) => {
              if (readOnly || maxLength !== undefined && next.length > maxLength) change.cancel();
              else onChange(next);
            },
            onSubmit: () => { if (!readOnly) onSubmit(); },
          };
          if (node.kind === "input") {
            Input.Root(frame, props, (input) => Input.Field(input, shown));
          } else {
            Textarea.Root(frame, props, (area) => {
              if (shown.columns > 2) {
                text(frame, shown.x, shown.y, "›", area.focusWithin ? frame.theme.primary : frame.theme.muted, shown);
              }
              Textarea.Field(area, field);
            });
          }
          requestFocus(focusRequest, fieldIndex);
          break;
        }
      }
    }

    function renderDialog({ node, rect, id }: NonNullable<typeof dialog>) {
      if (rect.columns < 3 || rect.rows < 3) {
        scroll.capture(frame);
        return;
      }
      const { children, title, placement = "center", onClose } = node.props;
      const body = Column({ children });
      let box = rect;
      if (placement === "center") {
        const columns = Math.max(3, Math.min(64, rect.columns - 2));
        const rows = Math.max(intrinsicHeight(body, columns - 2) + 2,
          children.some(isFlexible) ? Math.floor(rect.rows * 0.8) : 0);
        box = center(rect, columns, rows);
      } else {
        box = { ...rect, columns: Math.min(30, rect.columns) };
      }

      frame.cursor = null;
      Dialog.Root(frame, {
        id, title, open: true,
        onOpenChange: (open, change) => { if (!open && onClose() === false) change.cancel(); },
      }, (root) => Dialog.Content(root, box, (content) => {
        render(body, content.rect, content.rect, id);
        scroll.capture(frame);
      }));
    }

    render(withReplyImages(read(frame.rect.columns), "app"), frame.rect, frame.rect, "app");
    if (dialog) renderDialog(dialog);
    else scroll.capture(frame);
    applyFocus();
    cache.replySources = visibleReplySources;
  };
}
