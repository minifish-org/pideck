import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { decode } from "jpeg-js";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import { PNG } from "pngjs";
import type { ChatImage, DraftImage } from "../shared/api";
import { localMessageImagePath } from "../shared/message-links";
import { draftImageLimitMessage } from "../ui/draft";

const previewSide = 320;
const maxEncodedBytes = 20 * 1024 * 1024;
const maxPixels = 12_000_000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export async function readAttachment(input: string, directory: string, encodedLimit: number): Promise<DraftImage> {
  const path = input.startsWith("~/") ? resolve(homedir(), input.slice(2)) : resolve(directory, input);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => {
    throw new Error("Could not open the image file.");
  });
  try {
    const before = await file.stat();
    if (!before.isFile() || !before.size) throw new Error("Choose a non-empty PNG or JPEG file.");
    if (Math.ceil(before.size / 3) * 4 > encodedLimit) throw new Error(draftImageLimitMessage);
    const buffer = Buffer.allocUnsafe(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length !== before.size || (await file.stat()).mtimeMs !== before.mtimeMs) {
      throw new Error("This image changed while opening. Try again.");
    }
    const bytes = buffer.subarray(0, length);
    const mimeType = bytes.subarray(0, 8).equals(pngSignature) ? "image/png"
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? "image/jpeg" : undefined;
    if (!mimeType) throw new Error("Choose a PNG or JPEG image.");
    return { mimeType, data: bytes.toString("base64"), name: basename(path).replace(/\p{Cc}/gu, " ") };
  } finally {
    await file.close();
  }
}

export function localMarkdownImages(markdown: string): { href: string; alt: string }[] {
  const definitions = new Map<string, string>();
  const images: ({ href: string; alt: string } | { identifier: string; alt: string })[] = [];
  const pending: Nodes[] = [fromMarkdown(markdown)];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if (node.type === "image") images.push({ href: node.url, alt: node.alt || "Reply image" });
    if (node.type === "imageReference") images.push({ identifier: node.identifier, alt: node.alt || "Reply image" });
    if ("children" in node) {
      for (let index = node.children.length - 1; index >= 0; index--) pending.push(node.children[index]!);
    }
  }

  const available = new Map<string, { href: string; alt: string }>();
  for (const image of images) {
    const href = "href" in image ? image.href : definitions.get(image.identifier);
    if (href && localMessageImagePath(href) && !available.has(href)) available.set(href, { href, alt: image.alt });
  }
  return [...available.values()];
}

export function supportsImage(mimeType: string): boolean {
  return mimeType === "image/png" || mimeType === "image/jpeg";
}

function decodePng(bytes: Buffer) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(pngSignature)
    || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Invalid PNG data.");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  // pngjs bounds inflate output for standard PNG rows, but not for Adam7 images.
  if (!width || !height || width * height > maxPixels || bytes[28] !== 0) {
    throw new Error("This PNG exceeds the terminal preview limits.");
  }
  return PNG.sync.read(bytes);
}

export function decodeImage(source: Pick<ChatImage, "data" | "mimeType">) {
  if (!supportsImage(source.mimeType)) throw new Error("Open this image in the desktop client.");
  if (!source.data || source.data.length > Math.ceil(maxEncodedBytes / 3) * 4) {
    throw new Error("This image exceeds the terminal preview limits.");
  }
  const bytes = Buffer.from(source.data, "base64");
  const { data, width, height } = source.mimeType === "image/png" ? decodePng(bytes) : decode(bytes, {
    useTArray: true,
    tolerantDecoding: false,
    maxResolutionInMP: maxPixels / 1_000_000,
    maxMemoryUsageInMB: 96,
  });
  const scale = Math.min(1, previewSide / Math.max(width, height));
  if (scale === 1) return { pixels: data, width, height };

  const previewWidth = Math.max(1, Math.round(width * scale));
  const previewHeight = Math.max(1, Math.round(height * scale));
  const preview = new Uint8Array(previewWidth * previewHeight * 4);
  for (let y = 0; y < previewHeight; y++) {
    const sourceY = Math.floor(y * height / previewHeight);
    for (let x = 0; x < previewWidth; x++) {
      const sourceX = Math.floor(x * width / previewWidth);
      const offset = (sourceY * width + sourceX) * 4;
      preview.set(data.subarray(offset, offset + 4), (y * previewWidth + x) * 4);
    }
  }
  return { pixels: preview, width: previewWidth, height: previewHeight };
}
