import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { offlineEnvironment } from "./environment.ts";
import { observeMaster } from "../shared/server-process.ts";
import { BUILD_DIR } from "../shared/paths.ts";

export interface StoryFixtureOptions {
  /** Name of the simulated host in Settings and thread details. */
  readonly machine?: string;
  /** ISO instant the child starts at. It must be later than the real time. */
  readonly clock?: string;
}

export function launchFixture(
  root: string,
  port: number,
  mode: "server" | "service" | "pair" | "broken" | "e2e" | "swarm" = "server",
  story?: StoryFixtureOptions,
) {
  // The permission flags and child-process guard must agree on one physical home.
  mkdirSync(root, { recursive: true });
  const home = realpathSync.native(root);
  const env = offlineEnvironment(home);
  if (story) {
    env.T3CODE_ENVIRONMENT_LABEL = story.machine ?? "Studio workstation";
    if (story.clock) env.ECHO_STORY_CLOCK = story.clock;
    mkdirSync(join(home, "projects"), { recursive: true });
  }
  if (mode === "swarm") env.ECHO_SWARM_FIXTURE = "1";
  if (mode === "service") env.ECHO_SERVICE = "1";
  // The native thread-details test needs the first-run "New thread" on
  // disk. Its Project is the disposable fixture home, never the checkout.
  if (mode === "e2e") env.T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD = "true";
  for (const dir of ["echo", "t3"]) mkdirSync(join(home, dir), { recursive: true });
  const child = spawn(
    process.execPath,
    [
      "--permission",
      // Node 26 requires this even to bind the disposable loopback server.
      // The offline guard limits connections to this port. CI also isolates the network.
      ...(process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : []),
      "--allow-child-process",
      "--allow-addons",
      "--allow-worker",
      "--allow-fs-read=" + import.meta.dirname,
      "--allow-fs-read=" + BUILD_DIR,
      "--allow-fs-read=" + home,
      "--allow-fs-write=" + home,
      join(import.meta.dirname, story ? "story/provider.ts" : "child.ts"),
    ],
    {
      cwd: home,
      windowsHide: true,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const observed = observeMaster(child);
  const counters = {
    verified: 0,
    requests: 0,
    sessions: 0,
    nativeTurns: 0,
    clarifications: 0,
    wakes: 0,
    leases: 0,
    retries: 0,
    reviews: 0,
    analyses: 0,
    realAdapters: 0,
    providerProcesses: 0,
    externalConnections: 0,
    registrationFailures: 0,
  };
  const id = randomUUID();
  let composed = false;
  let stopping = false;
  let disconnected = false;
  child.once("disconnect", () => {
    if (!stopping && mode !== "pair") disconnected = true;
  });
  child.on(
    "message",
    (input: {
      type: string;
      id?: string;
      counter: keyof typeof counters;
      label?: string;
      stack?: string;
    }) => {
      if (input.type === "fixture.composed" && input.id === id) composed = true;
      if (input.type === "fixture.count" && Object.hasOwn(counters, input.counter)) {
        counters[input.counter]++;
        if (input.label && counters[input.counter] <= 3)
          console.error("[offline] Blocked", input.label, input.stack);
      }
    },
  );
  const stop = async () => {
    stopping = true;
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      const exited = once(child, "close");
      child.kill();
      await Promise.race([exited, delay(4_000, undefined, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    }
  };
  const assertIsolated = () => {
    if (
      !composed ||
      disconnected ||
      ((!counters.verified || !counters.analyses) && mode !== "pair") ||
      counters.realAdapters ||
      counters.providerProcesses ||
      counters.externalConnections ||
      counters.registrationFailures
    ) {
      throw new Error(
        "Offline isolation failed. " +
          JSON.stringify({ ...counters, composed, disconnected }) +
          (counters.verified ? "" : "\n" + observed.logTail()),
      );
    }
  };
  const waitForPairing = async () => {
    // First-run migrations can outlast one wait on a busy machine. The child is
    // still starting, so the wait is repeated while it is alive.
    let token: string | undefined;
    for (let attempt = 0; token === undefined; attempt++) {
      try {
        token = await observed.waitForPairing();
      } catch (error) {
        const starting = child.exitCode === null && child.signalCode === null && !disconnected;
        if (
          !story ||
          attempt >= 3 ||
          !starting ||
          !/did not provide a pairing token/u.test(String(error))
        )
          throw error;
      }
    }
    assertIsolated();
    return token;
  };
  const finish = async () => {
    await stop();
    assertIsolated();
    console.log("[offline] " + JSON.stringify(counters));
  };
  const browserRequest = (url: string) => {
    const target = new URL(url);
    if (!["http:", "https:", "ws:", "wss:"].includes(target.protocol)) return;
    if (target.hostname === "127.0.0.1" && Number(target.port) === port) return;
    counters.externalConnections++;
    // The browser's proxy and resolver rules already deny external traffic.
    // Count even a rejected attempt and stop the backend immediately.
    child.kill();
  };
  child.send({
    type: "fixture.start",
    id,
    port,
    mode: mode === "e2e" || mode === "swarm" ? "server" : mode,
  });
  return {
    child,
    home,
    counters,
    waitForPairing,
    logTail: observed.logTail,
    assertIsolated,
    stop,
    finish,
    browserRequest,
  };
}

type ReviewProject = { environmentId: string; projectId: string };
export function fixtureBearer(child: ChildProcess, workspacePath: string): Promise<string> {
  return requestFixture(
    child,
    { type: "fixture.lease", workspacePath },
    (response) => response.authorization,
  );
}
export function fixtureReviewProject(child: ChildProcess): Promise<ReviewProject> {
  return requestFixture(child, { type: "fixture.reviewProject" }, (response) => response.project);
}
type FixtureResponse = {
  ok?: boolean;
  id?: string;
  authorization?: string;
  project?: ReviewProject;
  error?: string;
};
export function requestFixture<T>(
  child: ChildProcess,
  request:
    | { type: "fixture.lease"; workspacePath: string }
    | { type: "fixture.reviewProject" }
    | { type: "story.project"; folder: string; title: string }
    | { type: "story.clock"; at: string },
  read: (response: FixtureResponse) => T | undefined,
): Promise<T> {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      child.off("message", receive);
      child.off("disconnect", fail);
    };
    const fail = () => {
      cleanup();
      reject(new Error("Fixture provider did not respond."));
    };
    const receive = (response: FixtureResponse) => {
      if (response?.id !== id) return;
      cleanup();
      const value = read(response);
      if (value !== undefined) resolve(value);
      else reject(new Error(response.error ?? "Could not start fixture provider."));
    };
    const timer = setTimeout(fail, request.type.startsWith("story.") ? 15_000 : 5000);
    child.once("disconnect", fail);
    child.on("message", receive);
    if (!child.connected) return fail();
    child.send({ ...request, id }, (err) => {
      if (err) fail();
    });
  });
}
