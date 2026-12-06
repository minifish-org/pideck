import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp } from "tui";
import { createTerminalView } from "../src/tui/renderer";
import { Button, Column, Dialog, Input, Row, ScrollArea, Text } from "../src/ui/jsx-runtime";

test("terminal dialog keeps the workspace behind it and traps focus and mouse input", () => {
  let open = false;
  let canClose = false;
  let value = "";
  let submissions = 0;
  const app = createTestApp({ columns: 80, rows: 24, mouse: true, view: createTerminalView(() => Column({ children: [
    Button({ label: "Open search", focusRequest: 10, onPress: () => { open = true; } }),
    open && Dialog({ title: "Search sessions", onClose: () => {
      if (!canClose) return false;
      open = false;
    }, children: [
      Button({ label: "Search", onPress: () => { submissions++; } }),
      Input({ label: "Query", value, maxLength: 2, focusRequest: 11,
        onChange: (next) => { value = next; }, onSubmit: () => { submissions++; } }),
    ] }),
  ] })) });

  app.press("enter");
  assert.ok(app.find("Open search"));
  assert.ok(app.find("Search sessions"));
  app.click(2, 0);
  app.input("abc");
  assert.equal(value, "ab");
  app.press("enter");
  app.press("tab");
  app.press("enter");
  app.press("tab");
  app.press("enter");
  assert.equal(submissions, 3);

  app.press("escape");
  assert.ok(app.find("Search sessions"));
  canClose = true;
  app.press("escape");
  assert.equal(app.find("Search sessions"), null);
  assert.ok(app.find("Open search"));
});

test("terminal navigation drawer fits and supports dragging its scrollbar at the minimum size", () => {
  const app = createTestApp({ columns: 36, rows: 12, mouse: true, view: createTerminalView(() => Column({ children: [
    Text({ children: "Workspace" }),
    Row({ grow: true, children: [
      Column({ grow: true, children: Text({ children: "Conversation" }) }),
      Dialog({ title: "Projects", placement: "navigation", onClose: () => {}, children:
        ScrollArea({ label: "Workspace navigation", grow: true, children:
          Array.from({ length: 100 }, (_, index) => Text({ children: `Project ${index + 1}` })),
        }),
      }),
    ] }),
  ] })) });

  assert.ok(app.find("Workspace"));
  assert.ok(app.find("Projects"));
  assert.equal(app.find("Conversation"), null);
  assert.equal(app.cell(28, 2).text, "┃");
  app.input("\x1b[<0;29;3M\x1b[<32;4;12M\x1b[<0;4;12m");
  assert.ok(app.find("Project 100"));
});
