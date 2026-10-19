import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { loadWebMedia, optimizeImageBufferForWebMedia } from "./web-media.js";

// Models the field failure: on locked-down Windows hosts the rastermill `execFile`
// into ImageMagick/GraphicsMagick is blocked and throws `spawn EPERM`. That used to
// discard the whole attachment and make the model ask the user to resend it.
const { spawnEperm } = vi.hoisted(() => ({
  spawnEperm: Object.assign(new Error("spawn EPERM"), { code: "EPERM" }),
}));

vi.mock("./media-services.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./media-services.js")>();
  const refuse = async (): Promise<never> => {
    throw spawnEperm;
  };
  return {
    ...actual,
    createImageProcessor: (() => ({ encode: refuse })) as typeof actual.createImageProcessor,
  };
});

const OVERSIZED = { width: 2049, height: 64 };
const POLICY = {
  quality: "balanced" as const,
  models: [{ preferredSidePx: 2048, maxSidePx: 6000 }],
};

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload) >>> 0, 0);
  return Buffer.concat([length, payload, crc]);
}

/** Truecolor PNG just past the preferred side, so delivery needs it resized. */
function oversizedPng(): Buffer {
  const { width, height } = OVERSIZED;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    for (let x = 0; x < width; x += 1) {
      const pixel = row + 1 + x * 3;
      raw[pixel] = x & 0xff;
      raw[pixel + 1] = y & 0xff;
      raw[pixel + 2] = (x + y) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("image optimization fallback when the native backend is blocked", () => {
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "web-media-fallback-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("delivers the untouched original for inbound attachments", async () => {
    const png = oversizedPng();
    const file = path.join(dir, "inbound.png");
    await writeFile(file, png);

    const result = await loadWebMedia(file, {
      maxBytes: 6 * 1024 * 1024,
      localRoots: [dir],
      imageCompression: POLICY,
    });

    expect(result.buffer.equals(png)).toBe(true);
    expect(result.buffer.length).toBe(png.length);
    expect(result.contentType).toBe("image/png");
    expect(result.kind).toBe("image");
  });

  it("delivers the untouched original for direct image buffers", async () => {
    const png = oversizedPng();

    const result = await optimizeImageBufferForWebMedia({
      buffer: png,
      contentType: "image/png",
      maxBytes: 6 * 1024 * 1024,
      imageCompression: POLICY,
    });

    expect(result.buffer).toBe(png);
    expect(result.contentType).toBe("image/png");
  });

  it("still fails when the original exceeds the byte cap", async () => {
    const png = oversizedPng();

    await expect(
      optimizeImageBufferForWebMedia({
        buffer: png,
        contentType: "image/png",
        maxBytes: 1024,
        imageCompression: POLICY,
      }),
    ).rejects.toThrow(/spawn EPERM/);
  });
});