import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp } from "tui";
import { createTerminalView } from "../src/tui/renderer";
import { Column, Row, ScrollArea, Text } from "../src/ui/jsx-runtime";

function lines(label: string, count: number) {
  return Array.from({ length: count }, (_, index) => Text({ children: `${label} ${index + 1}` }));
}

function mouse(code: number, x: number, y: number, release = false) {
  return `\x1b[<${code};${x + 1};${y + 1}${release ? "m" : "M"}`;
}

test("terminal scrollbar drag keeps its original area when crossing the other pane", () => {
  const app = createTestApp({ columns: 80, rows: 24, mouse: true, view: createTerminalView(() => Row({ children: [
    Column({ size: 20, children: [ScrollArea({ label: "Navigation", grow: true, children: lines("Nav", 100) })] }),
    Column({ grow: true, children: [
      ScrollArea({ label: "Conversation", grow: true, followEnd: true, children: lines("Message", 100) }),
      Text({ children: "Composer" }),
    ] }),
  ] })) });

  assert.equal(app.cell(19, 0).text, "┃");
  assert.equal(app.cell(79, 22).text, "┃");
  app.input(mouse(0, 79, 22) + mouse(32, 4, 0) + mouse(0, 4, 0, true));
  assert.deepEqual(app.find("Message 1"), { x: 22, y: 0 });
  assert.deepEqual(app.find("Nav 1"), { x: 2, y: 0 });
  assert.equal(app.cell(79, 0).text, "┃");

  app.input(mouse(32, 79, 22));
  assert.ok(app.find("Message 1"));
  app.wheel(23, 3, "down");
  assert.deepEqual(app.find("Message 2"), { x: 22, y: 0 });
  app.press("end");
  assert.ok(app.find("Message 100"));

  app.input(mouse(0, 19, 0) + mouse(32, 55, 23) + mouse(0, 55, 23, true));
  assert.ok(app.find("Nav 100"));
  assert.ok(app.find("Message 100"));
  app.click(19, 0);
  assert.deepEqual(app.find("Nav 1"), { x: 2, y: 0 });
});

test("terminal scroll-to-end requests resume following until the reader scrolls up again", () => {
  let count = 100;
  let scrollToEnd = 0;
  const app = createTestApp({ columns: 80, rows: 24, mouse: true, view: createTerminalView(() => ScrollArea({
    label: "Conversation", grow: true, followEnd: true, scrollToEnd, children: lines("Message", count),
  })) });
  assert.ok(app.find("Message 100"));

  app.press("home");
  count++;
  app.frame.redraw();
  assert.deepEqual(app.find("Message 1"), { x: 2, y: 0 });
  assert.equal(app.find("Message 101"), null);

  scrollToEnd++;
  app.frame.redraw();
  assert.deepEqual(app.find("Message 101"), { x: 2, y: 23 });
  assert.equal(app.cell(79, 23).text, "┃");

  count++;
  app.frame.redraw();
  assert.ok(app.find("Message 102"));
  app.wheel(5, 5, "up");
  assert.equal(app.find("Message 102"), null);
  app.frame.redraw();
  assert.equal(app.find("Message 102"), null);
});
