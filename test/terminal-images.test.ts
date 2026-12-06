import assert from "node:assert/strict";
import { test } from "node:test";
import { encode } from "jpeg-js";
import { PNG } from "pngjs";
import { decodeImage, localMarkdownImages } from "../src/tui/images";

function pngBytes(width: number, height: number) {
  const image = new PNG({ width, height });
  image.data.fill(255);
  return PNG.sync.write(image);
}

test("terminal image previews decode PNG and JPEG and bound the rendered dimensions", () => {
  const fixture = { width: 8, height: 4, data: Buffer.alloc(8 * 4 * 4, 255) };
  for (const [mimeType, bytes] of [
    ["image/png", pngBytes(fixture.width, fixture.height)],
    ["image/jpeg", encode(fixture).data],
  ] as const) {
    const preview = decodeImage({ mimeType, data: bytes.toString("base64") });
    assert.equal(preview.width, fixture.width);
    assert.equal(preview.height, fixture.height);
    assert.equal(preview.pixels.length, fixture.data.length);
  }

  const wide = pngBytes(640, 160);
  const preview = decodeImage({ mimeType: "image/png", data: wide.toString("base64") });
  assert.equal(preview.width, 320);
  assert.equal(preview.height, 80);
  assert.equal(preview.pixels.length, 320 * 80 * 4);
});

test("terminal image previews refuse unsupported and oversized formats before allocating pixels", () => {
  const fixture = { width: 8, height: 4, data: Buffer.alloc(8 * 4 * 4, 255) };
  const png = pngBytes(fixture.width, fixture.height);
  const interlaced = Buffer.from(png);
  interlaced[28] = 1;
  const oversized = Buffer.from(png);
  oversized.writeUInt32BE(4096, 16);
  oversized.writeUInt32BE(4096, 20);
  for (const bytes of [interlaced, oversized]) {
    assert.throws(() => decodeImage({ mimeType: "image/png", data: bytes.toString("base64") }), /terminal preview limits/);
  }
  assert.throws(() => decodeImage({ mimeType: "image/png", data: "AA==" }), /Invalid PNG data/);
  assert.throws(() => decodeImage({ mimeType: "image/webp", data: "AA==" }), /desktop client/);

  const jpeg = encode(fixture).data;
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frame >= 0);
  jpeg.writeUInt16BE(4096, frame + 5);
  jpeg.writeUInt16BE(4096, frame + 7);
  assert.throws(() => decodeImage({ mimeType: "image/jpeg", data: jpeg.toString("base64") }), /maxResolutionInMP/);
});

test("terminal reply previews recognize local Markdown images and ignore code and external sources", () => {
  const markdown = [
    "![Direct](screen.png) ![By reference][fixture] ![Duplicate](screen.png)",
    "![](unlabelled.png)",
    "![Remote](https://example.com/image.png) ![Embedded](data:image/png;base64,AA==)",
    "![File URL](file:///tmp/image.png) ![Network path](//example.com/image.png)",
    "`![Inline code](inline.png)` \\![Escaped](escaped.png)",
    "",
    "~~~md",
    "![Fenced code](fenced.png)",
    "~~~",
    "",
    "[fixture]: docs/figure%20one.jpeg",
  ].join("\n");
  assert.deepEqual(localMarkdownImages(markdown), [
    { href: "screen.png", alt: "Direct" },
    { href: "docs/figure%20one.jpeg", alt: "By reference" },
    { href: "unlabelled.png", alt: "Reply image" },
  ]);
});
