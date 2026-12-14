/** Encoding and metadata shared by product screens and workspace guide crops. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Path from "node:path";
import { REPO_ROOT } from "../shared/paths.ts";

export const SCREENSHOTS_DIR = Path.join(REPO_ROOT, "site", "public", "screenshots");
export const WEBP = { quality: 90, effort: 6 } as const;

export function echoVersion(): string | null {
  const file = Path.join(REPO_ROOT, "package.json");
  return (JSON.parse(Fs.readFileSync(file, "utf8")) as { version?: string }).version ?? null;
}

// Sharp is a site-only dependency. Keep listing views and importing tests independent of it.
interface Sharp {
  (input: Buffer): {
    metadata(): Promise<{ width?: number; height?: number; format?: string }>;
    stats(): Promise<{ channels: ReadonlyArray<{ stdev: number }> }>;
    webp(options: { quality: number; effort: number }): { toBuffer(): Promise<Buffer> };
  };
}

function loadSharp(): Sharp {
  try {
    return createRequire(Path.join(REPO_ROOT, "site", "package.json"))("sharp") as Sharp;
  } catch {
    throw new Error("sharp is not installed. Run npm install in site/ first.");
  }
}

type ExpectedSize = { width: number; height: number } | "guide";

export function createEncoder() {
  const sharp = loadSharp();
  return async (name: string, png: Buffer, expected: ExpectedSize) => {
    const source = sharp(png);
    const { width, height } = await source.metadata();
    assert(width && height, name + " has no dimensions.");
    if (expected === "guide") {
      assert(width > 200 && height > 60, name + " is clipped.");
    } else {
      assert.deepEqual(
        [width, height],
        [expected.width, expected.height],
        name + " has the wrong size.",
      );
    }
    const { channels } = await source.stats();
    const threshold = expected === "guide" ? 5 : 6;
    assert(
      channels.some(({ stdev }) => stdev > threshold),
      name + " is blank.",
    );
    const data = await source.webp(WEBP).toBuffer();
    const exported = await sharp(data).metadata();
    assert.deepEqual(
      [exported.format, exported.width, exported.height],
      ["webp", width, height],
      name + " did not export as a WebP of the same size.",
    );
    if (expected !== "guide") {
      assert(
        data.length > 4_000 && data.length < 1_500_000,
        name + " has an implausible file size.",
      );
    }
    return {
      data,
      entry: {
        name,
        file: name + ".webp",
        width,
        height,
        bytes: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      },
    };
  };
}

export type Encoder = ReturnType<typeof createEncoder>;
export type Frame = Awaited<ReturnType<Encoder>>;
