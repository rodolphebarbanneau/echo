// Run with: node --test scripts/scenarios/visual/visual-regression.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import test from "node:test";
import * as Zlib from "node:zlib";
import { demoAreas } from "../demo/visual-areas.ts";
import { e2eAreas } from "../e2e/visual-areas.ts";
import { acceptedDifferences, type AcceptedDifference } from "./accepted-differences.ts";
import type { VisualArea } from "./areas.ts";
import { compareArea, type Rect } from "./compare.ts";
import { checkDefinitions, judgeArea, type Status } from "./judge.ts";
import { decodePng, encodePng, type Image } from "./png.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "../../..");
const CLI = Path.join(REPO_ROOT, "scripts", "visual-regression.ts");

/** A screenshot stand-in in which every pixel differs from its neighbours. */
function pattern(width: number, height: number): Image {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(
        [(x * 7 + y * 3) & 255, (x * 5 + y * 11) & 255, (x + y * 13) & 255, 255],
        (y * width + x) * 4,
      );
    }
  }
  return { width, height, data };
}

const copy = (image: Image) => ({ ...image, data: image.data.slice() });

/** Moves the content of a rectangle down, leaving the vacated rows as they were. */
function moveDown(image: Image, { x, y, width, height }: Rect, distance: number) {
  const moved = copy(image);
  for (let row = y + distance; row < y + height; row++) {
    const from = ((row - distance) * image.width + x) * 4;
    moved.data.set(image.data.subarray(from, from + width * 4), (row * image.width + x) * 4);
  }
  return moved;
}

function fill(
  image: Image,
  { x, y, width, height }: Rect,
  color: readonly [number, number, number, number],
) {
  const filled = copy(image);
  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++)
      filled.data.set(color, (row * image.width + column) * 4);
  }
  return filled;
}

const area: VisualArea = {
  id: "shot/part",
  feature: "Boards",
  shot: "shot",
  viewport: { width: 120, height: 80 },
  rect: { x: 10, y: 10, width: 60, height: 40 },
  shows: "a test area",
};
const acceptance: AcceptedDifference = {
  suite: "demo",
  area: area.id,
  within: { x: 20, y: 20, width: 10, height: 10 },
  defect: "The label was clipped.",
  correction: "The label wraps.",
  coveredBy: "scripts/test-demo.ts#Boards",
};
const judge = (
  baseline: Image | null,
  current: Image | null,
  accepted: AcceptedDifference[] = [],
) => judgeArea(area, baseline, current, accepted, "scripts/test-demo.ts", () => "comparison.png");

test("PNG files survive a round trip and every row filter is decoded", () => {
  const image = pattern(9, 5);
  assert.deepEqual(decodePng(encodePng(image)), image);

  // The same pixels, encoded with one of the five PNG row filters on each row.
  const stride = image.width * 4;
  const raw = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y++) {
    raw[y * (stride + 1)] = y;
    for (let x = 0; x < stride; x++) {
      const at = (dx: number, dy: number) =>
        x + dx < 0 || y + dy < 0 ? 0 : image.data[(y + dy) * stride + x + dx]!;
      const [left, up, upLeft] = [at(-4, 0), at(0, -1), at(-4, -1)];
      const estimate = left + up - upLeft;
      const leftDistance = Math.abs(estimate - left);
      const upDistance = Math.abs(estimate - up);
      const diagonalDistance = Math.abs(estimate - upLeft);
      const paeth =
        leftDistance <= upDistance && leftDistance <= diagonalDistance
          ? left
          : upDistance <= diagonalDistance
            ? up
            : upLeft;
      const predicted = [0, left, up, (left + up) >> 1, paeth][y];
      assert.ok(predicted !== undefined);
      raw[y * (stride + 1) + 1 + x] = (at(0, 0) - predicted) & 255;
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "latin1");
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(Zlib.crc32(body, Zlib.crc32(head.subarray(4))), 0);
    return Buffer.concat([head, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const file = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", Zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  assert.deepEqual(decodePng(file), image);
});

test("a difference is measured, located and recognised as a move", () => {
  const baseline = pattern(120, 80);
  assert.equal(compareArea(baseline, copy(baseline), area.rect), null);

  const outside = fill(baseline, { x: 90, y: 60, width: 5, height: 5 }, [0, 0, 0, 255]);
  assert.equal(
    compareArea(baseline, outside, area.rect),
    null,
    "Changes outside the area are not its concern",
  );

  const dot = compareArea(
    baseline,
    fill(baseline, { x: 22, y: 24, width: 3, height: 2 }, [1, 2, 3, 255]),
    area.rect,
  );
  assert.ok(dot);
  assert.deepEqual(dot.bounds, { x: 22, y: 24, width: 3, height: 2 });
  assert.equal(dot.changedPixels, 6);
  assert.equal(dot.shift, null);

  const moved = compareArea(baseline, moveDown(baseline, area.rect, 3), area.rect);
  assert.ok(moved);
  assert.deepEqual(moved.shift, { dx: 0, dy: 3 });
});

test("an area matches, fails with a diagnosis, or is excused only inside its accepted rectangle", () => {
  const baseline = pattern(120, 80);
  assert.equal(judge(baseline, copy(baseline)).status, "match");

  const moved = judge(baseline, moveDown(baseline, area.rect, 3));
  assert.equal(moved.status, "changed");
  assert.equal(moved.comparison, "comparison.png");
  assert.match(moved.observed.join("\n"), /pixels changed/);
  assert.match(moved.observed.join("\n"), /moved 3 px down/);

  const inside = fill(baseline, { x: 22, y: 22, width: 4, height: 4 }, [9, 9, 9, 255]);
  assert.equal(judge(baseline, inside, [acceptance]).status, "accepted");

  const beyond = fill(baseline, { x: 22, y: 22, width: 30, height: 4 }, [9, 9, 9, 255]);
  const rejected = judge(baseline, beyond, [acceptance]);
  assert.equal(
    rejected.status,
    "changed",
    "An accepted difference must not excuse changes outside its rectangle",
  );
  assert.match(rejected.observed.join("\n"), /reach outside it/);

  assert.equal(judge(baseline, copy(baseline), [acceptance]).status, "stale-acceptance");
});

test("screenshots that cannot prove anything fail instead of passing", () => {
  const baseline = pattern(120, 80);
  assert.equal(judge(baseline, null).status, "missing-current");
  assert.equal(judge(null, baseline).status, "missing-baseline");
  assert.equal(judge(baseline, pattern(100, 80)).status, "resized");

  const empty = fill(baseline, area.rect, [0, 0, 0, 255]);
  assert.equal(judge(empty, copy(empty)).status, "blank-baseline");
  assert.match(judge(empty, baseline).observed.join("\n"), /this content is new/);
  assert.match(judge(baseline, empty).observed.join("\n"), /the content is gone/);
});

test("the area lists and the accepted differences are well formed", () => {
  for (const [suite, areas] of [
    ["e2e", e2eAreas],
    ["demo", demoAreas],
  ] as const) {
    const accepted = acceptedDifferences.filter((entry) => entry.suite === suite);
    assert.deepEqual(checkDefinitions(suite, areas, accepted, REPO_ROOT), []);
  }
  const problems = checkDefinitions(
    "demo",
    [area, area, { ...area, id: "shot/wide", rect: { x: 100, y: 0, width: 60, height: 10 } }],
    [
      { ...acceptance, area: "shot/unknown" },
      {
        ...acceptance,
        within: { x: 0, y: 0, width: 5, height: 5 },
        defect: " ",
        coveredBy: "scripts/missing.ts",
      },
    ],
    REPO_ROOT,
  );
  assert.deepEqual(
    problems.map((problem) => problem.replace(/ \(.*| covers.*|, which.*/, "")),
    [
      "Area shot/part is listed twice.",
      "Area shot/wide",
      "Accepted difference for shot/unknown names no area of the demo suite.",
      "Accepted difference for shot/part",
      "Accepted difference for shot/part does not state its defect.",
      "Accepted difference for shot/part is covered by scripts/missing.ts",
    ],
  );
});

test("the command compares two directories, reports failures by feature and never writes a baseline", () => {
  const root = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-visual-"));
  try {
    const directory = (name: string) => {
      const path = Path.join(root, name);
      Fs.mkdirSync(path);
      return path;
    };
    const baseline = directory("baseline");
    const same = directory("same");
    const changed = directory("changed");
    const report = directory("report");
    const target = demoAreas.find(({ id }) => id === "01-root/brief");
    assert.ok(target, "Expected the root brief in the demo areas");
    const missing = demoAreas.find(({ shot }) => shot !== target.shot)?.shot;
    assert.ok(missing, "Expected a second screenshot to omit");
    const images = new Map<string, Image>();
    for (const { shot, viewport } of demoAreas) {
      if (!images.has(shot)) images.set(shot, pattern(viewport.width, viewport.height));
    }
    const allowed = acceptedDifferences.filter((item) => item.suite === "demo");
    for (const [shot, image] of images) {
      const file = encodePng(image);
      Fs.writeFileSync(Path.join(baseline, shot + ".png"), file);
      // Include a change inside each permitted correction. The CLI rejects obsolete exceptions.
      const current = copy(image);
      for (const { area, within } of allowed) {
        if (demoAreas.find((region) => region.id === area)?.shot !== shot) continue;
        const pixel = (current.width * within.y + within.x) * 4;
        current.data[pixel] = current.data[pixel]! ^ 255;
      }
      const updated = encodePng(current);
      Fs.writeFileSync(Path.join(same, shot + ".png"), updated);
      if (shot === missing) continue;
      const edited = shot === target.shot ? encodePng(moveDown(current, target.rect, 4)) : updated;
      Fs.writeFileSync(Path.join(changed, shot + ".png"), edited);
    }
    const snapshot = () =>
      Fs.readdirSync(baseline).map((name) => [
        name,
        Fs.statSync(Path.join(baseline, name)).mtimeMs,
      ]);
    const before = snapshot();
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

    const matching = run("demo", "--baseline", baseline, "--current", same, "--report", report);
    assert.equal(matching.status, 0, matching.stderr);
    assert.match(
      matching.stdout,
      new RegExp(`${demoAreas.length - allowed.length} of ${demoAreas.length} areas match`),
    );

    const failing = run("demo", "--baseline", baseline, "--current", changed, "--report", report);
    assert.equal(failing.status, 1);
    assert.match(failing.stderr, /FAILED in Boards: 01-root\/brief/);
    assert.match(failing.stderr, /Expected: the same pixels as the baseline/);
    assert.match(failing.stderr, /moved 4 px down/);
    assert.match(failing.stderr, new RegExp(`The run saved no ${missing}\\.png`));
    const comparison = decodePng(
      Fs.readFileSync(Path.join(report, "01-root--brief.comparison.png")),
    );
    assert.equal(comparison.width, target.rect.width * 3 + 16);
    assert.equal(comparison.height, target.rect.height);
    const saved: {
      results: Array<{ id: string; status: Status }>;
      onlyInBaseline: string[];
    } = JSON.parse(Fs.readFileSync(Path.join(report, "report.json"), "utf8"));
    assert.equal(saved.results.find(({ id }) => id === target.id)?.status, "changed");
    assert.deepEqual(saved.onlyInBaseline, [missing]);

    assert.equal(
      run("demo", "--baseline", baseline, "--current", baseline, "--report", report).status,
      2,
    );
    assert.equal(run("demo", "--current", same).status, 2, "A baseline must be named explicitly");
    assert.equal(run("demo", "--baseline", baseline, "--current", same, "--update").status, 2);
    assert.deepEqual(snapshot(), before, "The baseline directory must be left untouched");
  } finally {
    Fs.rmSync(root, { recursive: true, force: true });
  }
});
