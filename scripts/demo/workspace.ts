import * as Fs from "node:fs";
import * as Path from "node:path";
import type { launchFixture } from "../offline/provider.ts";
import { seedClassic } from "./classic.ts";
import { createDemoClient } from "../offline/client.ts";
import { orchestratorLease } from "./dataset.ts";
import type { StorySummary } from "./story/seed.ts";

/**
 * The data a new sample workspace starts with. "classic" is the fixed review dataset
 * the automated tests assert against. "story" is the Loftline 2.4 release, played by
 * simulated workers, and needs a fixture started with launchStoryFixture.
 */
export type DemoScenario = "classic" | "story";
const SEEDED_FLAG = ".demo-seeded";
const STORY_FLAG = "story ";

export function prepareDemoRoot(directory: string, fresh: boolean): string {
  // Native projects live in this directory and can contain user work. Never clear it on startup.
  Fs.mkdirSync(directory, { recursive: true });
  return fresh ? Fs.mkdtempSync(Path.join(directory, "fresh-")) : directory;
}

/** Which scenario a data root holds, or null before it has been seeded. */
export function seededDemoScenario(dataRoot: string): DemoScenario | null {
  try {
    return Fs.readFileSync(Path.join(dataRoot, SEEDED_FLAG), "utf8").startsWith(STORY_FLAG)
      ? "story"
      : "classic";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function openSession(baseUrl: string, credential: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/browser-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential }),
  });
  if (!response.ok) {
    throw new Error(`[demo] Failed to authenticate demo seeder (${response.status}).`);
  }
  const cookies = response.headers.getSetCookie();
  if (!cookies.length) throw new Error("[demo] No session cookie received from the demo server.");
  return cookies.map((cookie) => cookie.split(";", 1)[0]!).join("; ");
}

async function pairingToken(baseUrl: string, sessionCookie: string, fallback: string) {
  const response = await fetch(`${baseUrl}/api/auth/pairing-token`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sessionCookie },
    body: JSON.stringify({}),
  });
  if (!response.ok) return fallback;
  const { credential } = (await response.json()) as { credential?: string };
  return credential || fallback;
}

export async function seedAndPairDemo(
  fixture: ReturnType<typeof launchFixture>,
  dataRoot: string,
  port: number,
  // Callers that pass nothing keep the classic dataset. Seeded data is never replaced.
  options: {
    readonly scenario?: DemoScenario;
    /** The instant a story fixture's clock started at, if it runs on one. */
    readonly clock?: string;
  } = {},
) {
  const baseUrl = `http://127.0.0.1:${port}`;
  const startupToken = await fixture.waitForPairing();
  const sessionCookie = await openSession(baseUrl, startupToken);

  let story: StorySummary | null = null;
  if (seededDemoScenario(dataRoot)) {
    console.log(
      "[demo] Using the existing demo. Pass --fresh to create a separate sample workspace.",
    );
  } else {
    if (options.scenario === "story") {
      console.log(
        "[demo] Playing the Loftline 2.4 release story with simulated workers. This takes about two minutes...",
      );
      const { seedStory } = await import("./story/seed.ts");
      story = await seedStory(fixture, baseUrl, sessionCookie, {
        ...(options.clock ? { clock: options.clock } : {}),
        log: (line) => console.log("[demo]   " + line),
      });
      const { spaces, goals, actions, workers } = story.counts;
      console.log(
        `[demo] Seeded ${spaces} spaces, ${goals} goals, ${actions} actions and ${workers} worker reports.`,
      );
    } else {
      console.log("[demo] Seeding the classic review dataset...");
      const { spaces, goals, actions } = await seedClassic(
        createDemoClient(baseUrl, sessionCookie),
        (spaceId) => orchestratorLease(fixture, spaceId),
      );
      console.log(
        `[demo] Seeded ${spaces} spaces, ${goals} goals, ${actions} actions, 2 extra boards and 1 custom widget.`,
      );
    }
    const marker = (story ? STORY_FLAG : "") + new Date().toISOString();
    Fs.writeFileSync(Path.join(dataRoot, SEEDED_FLAG), marker, "utf8");
  }

  fixture.assertIsolated();
  const token = await pairingToken(baseUrl, sessionCookie, startupToken);
  const browserLaunchUrl = `${baseUrl}/pair#token=${token}`;
  return { baseUrl, browserLaunchUrl, sessionCookie, story };
}
