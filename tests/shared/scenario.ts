/**
 * Runs the named scenarios of an offline browser suite, one after another.
 *
 * A scenario is one user-visible behaviour of one feature. The suites are long and share a single
 * workspace, so a bare assertion message rarely says where a run went wrong. When a scenario
 * fails, the runner names the feature, what was expected of it, what was observed instead and
 * where the browser was, then rethrows the original error untouched.
 */

/** Runs `body` as the scenario "`feature`: `expectation`" and returns its result. */
export type ScenarioRunner = <T>(
  feature: string,
  expectation: string,
  body: () => Promise<T>,
) => Promise<T>;

const PAGE_DESCRIPTION_TIMEOUT_MS = 3_000;

/**
 * @param suite Prefix of the report lines, matching the suite's own log prefix.
 * @param describePage Where the browser is now, for example its path and viewport. It may return
 *   null before a page exists, and may fail or hang when the browser itself is the casualty.
 */
export function createScenarioRunner(
  suite: string,
  describePage: () => Promise<string | null>,
): ScenarioRunner {
  let passed = 0;
  let lastPassed: string | null = null;

  const pageDescription = async (): Promise<string> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<string>((resolve) => {
        timer = setTimeout(
          () => resolve("the browser did not answer"),
          PAGE_DESCRIPTION_TIMEOUT_MS,
        );
      });
      return (await Promise.race([describePage(), timeout])) ?? "no page was open yet";
    } catch (error) {
      return "unavailable (" + (error instanceof Error ? error.message : String(error)) + ")";
    } finally {
      clearTimeout(timer);
    }
  };

  return async (feature, expectation, body) => {
    try {
      const result = await body();
      passed += 1;
      lastPassed = feature + ": " + expectation;
      return result;
    } catch (error) {
      const observed = (error instanceof Error ? error.message : String(error)).split("\n");
      const progress = lastPassed
        ? `${passed} scenario${passed === 1 ? "" : "s"} passed, most recently "${lastPassed}"`
        : "this was the first scenario";
      console.error(
        [
          `[${suite}] FAILED in ${feature}`,
          `  Expected: ${expectation}`,
          `  Observed: ${observed.join("\n            ")}`,
          `  Page:     ${await pageDescription()}`,
          `  Progress: ${progress}`,
        ].join("\n"),
      );
      throw error;
    }
  };
}
