/**
 * Compares the screenshots of a scenario run against a baseline captured from a reference build.
 *
 *   node scripts/visual-regression.ts <e2e|demo> --baseline <dir> [--current <dir>] [--report <dir>] [--survey]
 *
 * Both directories hold the screenshots that scripts/test-e2e.ts or scripts/test-demo.ts save
 * when ECHO_E2E_SHOTS_DIR is set. Capture them on the same machine with the same browser: text
 * rendering differs between systems, and the comparison is exact.
 *
 * Only the stable areas listed beside the scenarios are compared. Any difference fails the run
 * unless scripts/scenarios/visual/accepted-differences.ts documents it. This script never writes
 * a baseline; it reads the two directories and writes its findings to the report directory.
 * `--survey` also lists what changed outside the compared areas, for information only.
 */
import * as Fs from "node:fs";
import * as Path from "node:path";
import { demoAreas } from "./scenarios/demo/visual-areas.ts";
import { e2eAreas } from "./scenarios/e2e/visual-areas.ts";
import { acceptedDifferences } from "./scenarios/visual/accepted-differences.ts";
import type { Suite, VisualArea } from "./scenarios/visual/areas.ts";
import { compareArea, contains, describeRect, type Rect } from "./scenarios/visual/compare.ts";
import { checkDefinitions, count, judgeArea, percent } from "./scenarios/visual/judge.ts";
import { decodePng, encodePng, type Image } from "./scenarios/visual/png.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const SUITES: Record<Suite, { areas: VisualArea[]; script: string; defaultShots: string | null }> =
  {
    e2e: { areas: e2eAreas, script: "scripts/test-e2e.ts", defaultShots: null },
    demo: { areas: demoAreas, script: "scripts/test-demo.ts", defaultShots: ".build/demo-check" },
  };

class UsageError extends Error {}

const isSuite = (name: string | undefined): name is Suite => name === "e2e" || name === "demo";

function parseArguments(argv: string[]) {
  const [suite, ...rest] = argv;
  if (!isSuite(suite)) throw new UsageError("Name the suite to compare: e2e or demo.");
  const options: Record<string, string> = {};
  let survey = false;
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index]!;
    if (flag === "--survey") survey = true;
    else if (["--baseline", "--current", "--report"].includes(flag) && rest[index + 1]) {
      options[flag.slice(2)] = rest[++index]!;
    } else throw new UsageError("Unknown or incomplete option: " + flag);
  }
  const { script, defaultShots } = SUITES[suite];
  if (!options.baseline) {
    throw new UsageError(
      `--baseline is required: the directory of screenshots saved by ${script} on the reference build.`,
    );
  }
  const current = options.current ?? process.env.ECHO_E2E_SHOTS_DIR ?? defaultShots;
  if (!current) {
    throw new UsageError(
      `--current is required: ${script} only saves screenshots when ECHO_E2E_SHOTS_DIR names a directory.`,
    );
  }
  const directories = {
    baseline: Path.resolve(options.baseline),
    current: Path.resolve(current),
    report: Path.resolve(
      options.report ?? Path.join(REPO_ROOT, ".build", "visual-regression", suite),
    ),
  };
  for (const side of ["baseline", "current"] as const) {
    if (!Fs.statSync(directories[side], { throwIfNoEntry: false })?.isDirectory()) {
      throw new UsageError(`The ${side} directory does not exist: ${directories[side]}`);
    }
  }
  if (new Set(Object.values(directories)).size < 3) {
    throw new UsageError(
      "The baseline, current and report directories must be three different directories.",
    );
  }
  return { suite, survey, ...directories };
}

function createLoader(directory: string) {
  const cache = new Map<string, Image | Error | null>();
  return (shot: string) => {
    if (!cache.has(shot)) {
      const file = Path.join(directory, shot + ".png");
      let image: Image | Error | null = null;
      if (Fs.existsSync(file)) {
        try {
          image = decodePng(Fs.readFileSync(file));
        } catch (error) {
          image = new Error(`${file} cannot be read: ${(error as Error).message}`);
        }
      }
      cache.set(shot, image);
    }
    return cache.get(shot)!;
  };
}

/** What changed outside the compared areas, per screenshot. Informative: it never fails the run. */
function survey(
  shots: string[],
  areas: VisualArea[],
  loaders: Record<"baseline" | "current", (shot: string) => Image | Error | null>,
) {
  const lines: string[] = [];
  for (const shot of shots) {
    const baseline = loaders.baseline(shot);
    const current = loaders.current(shot);
    if (!baseline || !current || baseline instanceof Error || current instanceof Error) continue;
    if (baseline.width !== current.width || baseline.height !== current.height) {
      lines.push(
        `${shot}: ${baseline.width}x${baseline.height} in the baseline, ${current.width}x${current.height} now`,
      );
      continue;
    }
    // Paint the compared areas identical in a copy, so that only the rest is measured.
    const masked: Image = { ...current, data: current.data.slice() };
    for (const { rect } of areas.filter((area) => area.shot === shot)) {
      if (!contains({ x: 0, y: 0, width: current.width, height: current.height }, rect)) continue;
      for (let y = rect.y; y < rect.y + rect.height; y++) {
        const from = (y * current.width + rect.x) * 4;
        masked.data.set(baseline.data.subarray(from, from + rect.width * 4), from);
      }
    }
    const frame: Rect = { x: 0, y: 0, width: current.width, height: current.height };
    const difference = compareArea(baseline, masked, frame);
    if (!difference) continue;
    lines.push(
      `${shot}: ${count(difference.changedPixels)} pixels (${percent(difference.changedPixels, difference.totalPixels)}) ` +
        `inside ${describeRect(difference.bounds)}`,
    );
  }
  return lines;
}

function main() {
  const {
    suite,
    baseline,
    current,
    report,
    survey: withSurvey,
  } = parseArguments(process.argv.slice(2));
  const { areas, script } = SUITES[suite];
  const accepted = acceptedDifferences.filter((entry) => entry.suite === suite);
  const problems = checkDefinitions(suite, areas, accepted, REPO_ROOT);
  if (problems.length) {
    console.error(`[visual] The ${suite} definitions are invalid:\n  ${problems.join("\n  ")}`);
    return 2;
  }

  Fs.mkdirSync(report, { recursive: true });
  for (const file of Fs.readdirSync(report)) {
    if (file === "report.json" || file.endsWith(".comparison.png"))
      Fs.rmSync(Path.join(report, file));
  }
  const loaders = { baseline: createLoader(baseline), current: createLoader(current) };
  const results = areas.map((area) =>
    judgeArea(
      area,
      loaders.baseline(area.shot),
      loaders.current(area.shot),
      accepted.filter((entry) => entry.area === area.id),
      script,
      (image) => {
        const file = Path.join(report, area.id.replace("/", "--") + ".comparison.png");
        Fs.writeFileSync(file, encodePng(image));
        return file;
      },
    ),
  );

  const listShots = (directory: string) =>
    Fs.readdirSync(directory)
      .filter((file) => file.endsWith(".png"))
      .map((file) => file.slice(0, -4))
      .sort();
  const baselineShots = listShots(baseline);
  const currentShots = listShots(current);
  const onlyInBaseline = baselineShots.filter((shot) => !currentShots.includes(shot));
  const onlyInCurrent = currentShots.filter((shot) => !baselineShots.includes(shot));

  console.log(
    `[visual] ${suite}: ${areas.length} areas of ${new Set(areas.map(({ shot }) => shot)).size} screenshots`,
  );
  console.log(`[visual]   baseline ${baseline}`);
  console.log(`[visual]   current  ${current}`);
  const failures = results.filter(({ status }) => status !== "match" && status !== "accepted");
  for (const { area, status, observed, comparison, accepted: entry } of results) {
    if (status === "match") continue;
    const failed = status !== "accepted";
    const print = failed ? console.error : console.log;
    print(`\n[visual] ${failed ? "FAILED" : "ACCEPTED"} in ${area.feature}: ${area.id}`);
    print(`  Area:     ${area.shows} (${describeRect(area.rect)} of ${area.shot}.png)`);
    print(
      `  Expected: ${status === "stale-acceptance" ? "no leftover accepted difference" : "the same pixels as the baseline"}`,
    );
    print(`  Observed: ${observed.join("\n            ")}`);
    if (comparison) print(`  Compare:  ${comparison} (baseline, current, changes in magenta)`);
    if (entry) {
      print(`  Defect:   ${entry.defect}`);
      print(`  Changed:  ${entry.correction}`);
      print(`  Test:     ${entry.coveredBy}`);
    }
  }

  const surveyed = withSurvey ? survey(currentShots, areas, loaders) : [];
  if (withSurvey) {
    console.log(
      `\n[visual] Outside the compared areas, ${surveyed.length} screenshots differ. This is for information only:\n` +
        "         it includes the avatar, the clock and the relative times that change on every run.",
    );
    for (const line of surveyed) console.log("  " + line);
  }
  if (onlyInBaseline.length) {
    console.log(
      `\n[visual] Screenshots the baseline has and this run lacks: ${onlyInBaseline.join(", ")}`,
    );
  }
  if (onlyInCurrent.length) {
    console.log(`\n[visual] Screenshots this run added: ${onlyInCurrent.join(", ")}`);
  }

  Fs.writeFileSync(
    Path.join(report, "report.json"),
    JSON.stringify(
      {
        suite,
        baseline,
        current,
        results: results.map(
          ({ area, status, observed, difference, comparison, accepted: entry }) => ({
            id: area.id,
            feature: area.feature,
            shot: area.shot,
            rect: area.rect,
            shows: area.shows,
            status,
            observed,
            difference,
            comparison,
            accepted: entry,
          }),
        ),
        onlyInBaseline,
        onlyInCurrent,
        outsideComparedAreas: withSurvey ? surveyed : undefined,
      },
      null,
      2,
    ) + "\n",
  );

  const matched = results.filter(({ status }) => status === "match").length;
  const acceptedCount = results.filter(({ status }) => status === "accepted").length;
  const features = [...new Set(failures.map(({ area }) => area.feature))];
  console.log(
    `\n[visual] ${matched} of ${areas.length} areas match` +
      (acceptedCount ? `, ${acceptedCount} differ as accepted` : "") +
      (failures.length ? `, ${failures.length} failed in ${features.join(", ")}` : "") +
      `. Report: ${Path.join(report, "report.json")}`,
  );
  return failures.length ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error("[visual] " + error.message);
  console.error(
    "Usage: node scripts/visual-regression.ts <e2e|demo> --baseline <dir> [--current <dir>] [--report <dir>] [--survey]",
  );
  process.exitCode = 2;
}
