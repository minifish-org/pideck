import { definePrimitive, ScrollArea, text } from "tui";
import type { Frame, Mouse, PrimitiveContext, Rect, RootProps } from "tui";

interface MouseRegionProps extends RootProps {
  handle: (mouse: Mouse) => boolean;
}

const MouseRegion = definePrimitive({
  name: "scrollbar-mouse",
  state: (_context: PrimitiveContext<MouseRegionProps>) => null,
  api: () => null,
  slots: (slot, Root) => ({
    Root,
    Area: slot("area", { mouse: (key, { props }) => key.mouse ? props.handle(key.mouse) : false }),
  }),
});

function mouseRegion(frame: Frame, rect: Rect, handle: (mouse: Mouse) => boolean) {
  MouseRegion.Root(frame, { handle }, (root) => MouseRegion.Area(root, rect));
}

interface AreaOptions {
  id: string;
  label: string;
  total: number;
  followEnd?: boolean;
  scrollToEnd?: number;
}

interface Scrollbar {
  rect: Rect;
  thumbRows: number;
  thumbTop: number;
  maxOffset: number;
  scrollTo: (offset: number) => boolean;
}

interface Drag {
  id: string;
  grabRow: number;
  lastY: number;
}

function moveThumb(bar: Scrollbar, drag: Drag, y: number) {
  const travel = bar.rect.rows - bar.thumbRows;
  const top = Math.max(0, Math.min(travel, y - bar.rect.y - drag.grabRow));
  bar.scrollTo(Math.round(top * bar.maxOffset / travel));
}

interface RenderedArea {
  generation: number;
  trapped: boolean;
  request?: number;
  bar?: Scrollbar;
}

export function createTerminalScroll() {
  const areas = new Map<string, RenderedArea>();
  let drag: Drag | undefined;

  return {
    draw(frame: Frame, rect: Rect, options: AreaOptions, content: (offset: number, focused: boolean) => void) {
      const { id, label, total, followEnd, scrollToEnd } = options;
      const previousRequest = areas.get(id)?.request;
      const area: RenderedArea = { generation: frame.generation, request: scrollToEnd, trapped: frame.trapDepth > 0 };
      areas.set(id, area);
      ScrollArea.Root(frame, { id, label, total, stickToEnd: followEnd }, (root) => {
        ScrollArea.Viewport(root, rect, (viewport) => {
          if (scrollToEnd !== undefined && scrollToEnd !== previousRequest) viewport.api.scrollToEnd();
          const offset = viewport.api.offset();
          content(offset, viewport.focused);
          const maxOffset = total - rect.rows;
          if (maxOffset <= 0 || rect.columns < 2) return;

          const track = { x: rect.x + rect.columns - 1, y: rect.y, columns: 1, rows: rect.rows };
          const thumbRows = Math.max(1, Math.round(rect.rows * rect.rows / total));
          const thumbTop = Math.round((rect.rows - thumbRows) * offset / maxOffset);
          const bar = { rect: track, thumbRows, thumbTop, maxOffset, scrollTo: viewport.api.scrollTo };
          // Repaint the native bar using the offset after any scroll-to-end request.
          for (let row = 0; row < track.rows; row++) {
            const inThumb = row >= thumbTop && row < thumbTop + thumbRows;
            text(frame, track.x, track.y + row, inThumb ? "┃" : "│",
              inThumb ? frame.theme.primary : frame.theme.muted, track);
          }
          if (!frame.mouse || thumbRows >= track.rows) return;

          area.bar = bar;
          mouseRegion(frame, track, (mouse) => {
            if (mouse.action !== "press" || mouse.button !== "left") return false;
            const thumbRow = mouse.y - track.y - bar.thumbTop;
            const onThumb = thumbRow >= 0 && thumbRow < bar.thumbRows;
            drag = { id, grabRow: onThumb ? thumbRow : Math.floor(bar.thumbRows / 2), lastY: mouse.y };
            if (!onThumb) moveThumb(bar, drag, mouse.y);
            return true;
          });
        });
      });
    },

    capture(frame: Frame) {
      for (const [id, area] of areas) {
        if (area.generation !== frame.generation) areas.delete(id);
      }
      if (!drag) return;
      const area = areas.get(drag.id);
      if (!area?.bar || area.trapped !== (frame.trapDepth > 0)) {
        drag = undefined;
        return;
      }

      // tui routes mouse events by position. Handle the held drag anywhere on the screen.
      const bar = area.bar;
      mouseRegion(frame, frame.rect, (mouse) => {
        if (!drag) return false;
        if (mouse.action === "release" && (mouse.button === "left" || mouse.button === "none")) {
          drag = undefined;
          return true;
        }
        if (mouse.action === "move" || (mouse.action === "press" && mouse.button === "left")) drag = undefined;
        if (!drag || mouse.action !== "drag" || mouse.button !== "left") return false;
        if (mouse.y === drag.lastY) return true;
        drag.lastY = mouse.y;
        moveThumb(bar, drag, mouse.y);
        return true;
      });
    },
  };
}
