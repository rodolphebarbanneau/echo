/** Vocabulary shared by every offline end-to-end scenario. */
import type { launchFixture } from "../../scripts/offline/provider.ts";
import type { CdpPage } from "./browser.ts";

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`E2E ASSERTION FAILED: ${msg}`);
  }
}

/** The running workspace a scenario drives: one paired browser page and the server behind it. */
export interface E2eSession {
  readonly page: CdpPage;
  readonly baseUrl: string;
  /** Echo's data directory, which holds the Orchestrator and widget-builder workspaces. */
  readonly echoHome: string;
  /** The native T3 Code data directory of the same server. */
  readonly baseDir: string;
  readonly fixture: ReturnType<typeof launchFixture>;
}
