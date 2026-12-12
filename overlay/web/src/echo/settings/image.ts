const MAX_BYTES = 5 * 1024 * 1024;
const MAX_SIDE = 8192;
const MAX_PIXELS = 16_777_216;
const OUTPUT_SIDE = 256;

/** Reject unsupported containers and oversized bitmaps before invoking the browser decoder. */
export function rasterSize(data: Uint8Array): { width: number; height: number } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const bytes = (at: number, count: number) => String.fromCharCode(...data.slice(at, at + count));
  const uint24 = (at: number) => view.getUint16(at, true) + 65536 * view.getUint8(at + 2);
  if (data.length < 24 || data.length > MAX_BYTES) throw new Error("Choose an image up to 5 MB.");
  let width = 0;
  let height = 0;
  if (
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    bytes(12, 4) === "IHDR"
  ) {
    width = view.getUint32(16);
    height = view.getUint32(20);
  } else if (bytes(0, 4) === "RIFF" && bytes(8, 4) === "WEBP" && data.length >= 30) {
    switch (bytes(12, 4)) {
      case "VP8X":
        width = uint24(24) + 1;
        height = uint24(27) + 1;
        break;
      case "VP8L": {
        const bits = view.getUint32(21, true);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
        break;
      }
      case "VP8 ":
        width = view.getUint16(26, true) & 0x3fff;
        height = view.getUint16(28, true) & 0x3fff;
        break;
    }
  } else if (view.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 <= data.length && data[i] === 255;) {
      const marker = view.getUint8(i + 1);
      if (marker === 255) {
        i++;
        continue;
      }
      if (marker === 0xda || marker === 0xd9) break;
      const length = view.getUint16(i + 2);
      if (length < 2 || i + 2 + length > data.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        height = view.getUint16(i + 5);
        width = view.getUint16(i + 7);
        break;
      }
      i += 2 + length;
    }
  }
  if (!width || !height) throw new Error("Choose a PNG, JPEG or WebP image.");
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error("Use an image up to 16 megapixels and 8192 pixels per side.");
  }
  return { width, height };
}

export async function normalizeSpaceImage(file: File): Promise<string> {
  if (file.size > MAX_BYTES) throw new Error("Choose an image up to 5 MB.");
  const { width, height } = rasterSize(new Uint8Array(await file.arrayBuffer()));
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height !== width * height)
      throw new Error("Invalid image dimensions.");
    const ratio = Math.min(1, OUTPUT_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your device could not process this image.");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1]!;
  } finally {
    bitmap.close();
  }
}
