import { describe, expect, it } from "vite-plus/test";
import { rasterSize } from "./image";

function png(width: number, height: number) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe("Space image preflight", () => {
  it("reads PNG and progressive JPEG dimensions before decoding", () => {
    expect(rasterSize(png(512, 384))).toEqual({ width: 512, height: 384 });
    const data = new Uint8Array(32);
    data.set([255, 216, 255, 224, 0, 4, 0, 0, 255, 194, 0, 17, 8, 1, 128, 2, 0]);
    expect(rasterSize(data)).toEqual({ width: 512, height: 384 });
  });

  it("reads an extended WebP header from a slice", () => {
    const data = new Uint8Array(40).subarray(5);
    data.set(new TextEncoder().encode("RIFF....WEBPVP8X"));
    data.set([255, 1, 0, 127, 1, 0], 24);
    expect(rasterSize(data)).toEqual({ width: 512, height: 384 });
  });

  it("rejects markup, truncation, invalid dimensions, large bitmaps and oversized files", () => {
    for (const data of [
      new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      png(1, 1).slice(0, 20),
      png(0, 1),
      png(8193, 10),
      png(4096, 4097),
      new Uint8Array(5 * 1024 * 1024 + 1),
    ])
      expect(() => rasterSize(data)).toThrow();
  });
});
