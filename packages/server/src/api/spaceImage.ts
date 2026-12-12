// oxlint-disable effecttsgo/node-builtin-import -- The image identity is a deterministic SHA-256 digest of normalized PNG bytes.
import { createHash } from "node:crypto";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { EchoRpcError } from "@echo/contracts";

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxBytes = 320 * 1024;
const maxEdge = 256;

function invalid(): never {
  throw new EchoRpcError({
    code: "invalid_input",
    reason: "Use a PNG image of at most 256 × 256 pixels and 320 KiB.",
  });
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

/**
 * The picker rasterizes uploads with canvas. Accept only that narrow PNG subset,
 * validate the compressed stream against the dimensions and rebuild without metadata.
 * The server never stores a URL, SVG, animated image or arbitrary uploaded file.
 */
export function normalizeSpaceImage(base64: string) {
  if (base64.length > 4 * Math.ceil(maxBytes / 3)) invalid();
  const input = Buffer.from(base64, "base64");
  if (input.length > maxBytes || input.toString("base64") !== base64) invalid();
  if (!input.subarray(0, 8).equals(signature)) invalid();
  let header: Buffer | undefined;
  const parts: Buffer[] = [];
  let complete = false;
  for (let offset = 8; offset + 12 <= input.length;) {
    const size = input.readUInt32BE(offset);
    const end = offset + 8 + size;
    if (
      end + 4 > input.length ||
      crc32(input.subarray(offset + 4, end)) !== input.readUInt32BE(end)
    )
      invalid();
    const tag = input.toString("latin1", offset + 4, offset + 8);
    const data = input.subarray(offset + 8, end);
    offset = end + 4;
    if (!header) {
      if (tag !== "IHDR" || size !== 13) invalid();
      header = data;
    } else if (tag === "IDAT") {
      parts.push(data);
    } else if (tag === "IEND") {
      if (size !== 0 || offset !== input.length) invalid();
      complete = true;
    } else if (tag === "acTL" || tag === "tRNS" || !/^[a-z][A-Za-z]{3}$/.test(tag)) {
      invalid();
    }
  }
  if (!complete || !header || parts.length === 0) invalid();
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const channels = header[9] === 6 ? 4 : header[9] === 2 ? 3 : 0;
  if (
    width < 1 ||
    height < 1 ||
    width > maxEdge ||
    height > maxEdge ||
    !channels ||
    header[8] !== 8 ||
    header[10] ||
    header[11] ||
    header[12]
  )
    invalid();
  const stride = 1 + width * channels;
  const expected = height * stride;
  let rows: Buffer;
  try {
    rows = inflateSync(Buffer.concat(parts), { maxOutputLength: expected });
  } catch {
    return invalid();
  }
  if (rows.length !== expected) invalid();
  for (let start = 0; start < expected; start += stride) {
    if (rows[start]! > 4) invalid();
  }
  const png = Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { png, digest: createHash("sha256").update(png).digest("hex") };
}
