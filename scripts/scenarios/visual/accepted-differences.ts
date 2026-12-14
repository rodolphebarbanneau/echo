/**
 * Deliberate visible differences from the baseline.
 *
 * A difference is a regression until someone has investigated it. It may be recorded here only
 * when the baseline was demonstrably defective, the correction is narrow, and a regression test
 * covers the defect. Each entry excuses changed pixels inside one rectangle of one area and
 * nothing else: the comparison still fails for changes outside it, and fails for an entry whose
 * area matches the baseline again, so entries cannot outlive their reason.
 *
 * There is no way to accept every current screenshot at once. Baselines are captured from the
 * reference build by running the scenario scripts; this tooling only reads them.
 */
import type { Rect } from "./compare.ts";
import type { Suite } from "./areas.ts";

export interface AcceptedDifference {
  readonly suite: Suite;
  /** The id of the area that differs, as listed in the suite's visual areas. */
  readonly area: string;
  /** The part of the screenshot the correction may change. It must lie inside the area. */
  readonly within: Rect;
  /** What was wrong in the baseline, in terms a user would recognise. */
  readonly defect: string;
  /** What changed to correct it. */
  readonly correction: string;
  /** Repository path of the test that covers the defect, optionally followed by "#" and a test name. */
  readonly coveredBy: string;
}

export const acceptedDifferences: AcceptedDifference[] = [
  "01-root-orchestrator/details",
  "02-orbit-details/details",
].map((area) => ({
  suite: "demo",
  area,
  within: { x: 1322, y: 142, width: 86, height: 22 },
  defect:
    "The Orchestrator card showed the internal model identifier instead of the name in the picker.",
  correction: "Use the native model label in the Model row in both presentations.",
  coveredBy: "scripts/scenarios/demo/orchestrator.ts#verifyOrchestratorModelLabel",
}));
