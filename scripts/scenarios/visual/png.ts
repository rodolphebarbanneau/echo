/** Reads and writes the PNG screenshots the browser scenarios save, without any dependency. */
import * as Zlib from "node:zlib";

/** Pixels as RGBA bytes, row by row from the top left. */
export interface Image {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Samples per pixel for each PNG colour type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function decodePng(file: Buffer): Image {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new Error("Not a PNG file");
  let width = 0;
  let height = 0;
  let colorType = -1;
  let palette: Buffer | undefined;
  let transparency: Buffer | undefined;
  const compressed: Buffer[] = [];
  for (let offset = 8; offset + 12 <= file.length;) {
    const length = file.readUInt32BE(offset);
    const type = file.toString("latin1", offset + 4, offset + 8);
    const body = file.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9]!;
      if (body[8] !== 8 || !(colorType in CHANNELS) || body[12] !== 0) {
        throw new Error(
          `Unsupported PNG encoding (bit depth ${body[8]}, colour type ${colorType}, interlace ${body[12]}): ` +
            "only 8-bit, non-interlaced screenshots can be compared",
        );
      }
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") compressed.push(body);
    else if (type === "IEND") break;
    offset += length + 12;
  }
  if (!width || !height || !compressed.length) throw new Error("PNG has no image data");

  const channels = CHANNELS[colorType]!;
  const stride = width * channels;
  const raw = Zlib.inflateSync(Buffer.concat(compressed));
  if (raw.length < (stride + 1) * height) throw new Error("PNG image data is truncated");
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const source = y * (stride + 1) + 1;
    const target = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? rows[target + x - channels]! : 0;
      const up = y > 0 ? rows[target + x - stride]! : 0;
      const upLeft = x >= channels && y > 0 ? rows[target + x - stride - channels]! : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const byLeft = Math.abs(estimate - left);
        const byUp = Math.abs(estimate - up);
        const byUpLeft = Math.abs(estimate - upLeft);
        predicted = byLeft <= byUp && byLeft <= byUpLeft ? left : byUp <= byUpLeft ? up : upLeft;
      } else if (filter !== 0) throw new Error("PNG row " + y + " uses unknown filter " + filter);
      rows[target + x] = (raw[source + x]! + predicted) & 0xff;
    }
  }

  const data = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const from = pixel * channels;
    const to = pixel * 4;
    if (colorType === 6) {
      data[to] = rows[from]!;
      data[to + 1] = rows[from + 1]!;
      data[to + 2] = rows[from + 2]!;
      data[to + 3] = rows[from + 3]!;
    } else if (colorType === 2) {
      data[to] = rows[from]!;
      data[to + 1] = rows[from + 1]!;
      data[to + 2] = rows[from + 2]!;
      data[to + 3] = 255;
    } else if (colorType === 3) {
      const index = rows[from]!;
      if (!palette || index * 3 + 2 >= palette.length)
        throw new Error("PNG palette entry is missing");
      data[to] = palette[index * 3]!;
      data[to + 1] = palette[index * 3 + 1]!;
      data[to + 2] = palette[index * 3 + 2]!;
      data[to + 3] = transparency && index < transparency.length ? transparency[index]! : 255;
    } else {
      data[to] = data[to + 1] = data[to + 2] = rows[from]!;
      data[to + 3] = colorType === 4 ? rows[from + 1]! : 255;
    }
  }
  return { width, height, data };
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(Zlib.crc32(body, Zlib.crc32(head.subarray(4))), 0);
  return Buffer.concat([head, body, checksum]);
}

export function encodePng({ width, height, data }: Image): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", Zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
