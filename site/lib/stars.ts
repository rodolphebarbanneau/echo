import { repository } from "./releases.ts";

export const repositoryApi = "https://api.github.com/repos" + new URL(repository).pathname;

// Last verified at https://github.com/rodolphebarbanneau/echo on 2026-12-14.
// Only an offline or throttled static build needs this snapshot.
export const bundledStars = 1;

const refreshInterval = 5 * 60_000;

// Share one request across page renders in an export worker, and across
// navigation and duplicate links in a browser tab. No cookies or tokens.
export function createStarReader(request = fetch, now = Date.now) {
  let latest: number | null = null;
  let cached: Promise<number | null> | undefined;
  let expires = 0;

  async function refresh() {
    try {
      const response = await request(repositoryApi, {
        headers: { Accept: "application/vnd.github+json" },
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(3_000),
      });
      if (response.ok) {
        const data: unknown = await response.json();
        if (typeof data === "object" && data !== null && "stargazers_count" in data) {
          const count = data.stargazers_count;
          if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0)
            latest = count;
        }
      }
    } catch {
      // Offline, blocked, timed out or invalid JSON. Retain the last verified value.
    }
    return latest;
  }

  return () => {
    const time = now();
    if (!cached || time >= expires) {
      expires = time + refreshInterval;
      cached = refresh();
    }
    return cached;
  };
}

export const readStars = createStarReader();
