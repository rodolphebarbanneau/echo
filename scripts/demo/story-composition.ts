// Story composition for the offline child. Imported only through story-provider.ts.
// Both imports below resolve to the standard fixture composition, so the provider
// boundary, leases and the registration check are the fixture's own.
import { mkdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import * as Effect from "../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
} from "../../.build/t3code/packages/contracts/src/index.ts";
import { ProjectService } from "../../.build/t3code/apps/server/src/project/ProjectService.ts";
import { BUILT_IN_DRIVERS as fixtureDrivers } from "../../.build/t3code/apps/server/src/provider/builtInDrivers.ts";
import { makeEchoHostLive as fixtureHost } from "../../.build/t3code/apps/server/src/echo/EchoHostLive.ts";
import { ProjectionStoreV2 } from "../../.build/t3code/apps/server/src/orchestration-v2/ProjectionStore.ts";
import {
  prepareEchoSession,
  releaseEchoSession,
} from "../../.build/t3code/apps/server/src/echo/executionRoles.ts";
import { createDemoClient } from "./client.ts";
import { continueRollout } from "./story-rollout.ts";
import { bindStoryFollowUp, storyDiff, storyReport } from "./story-adapter.ts";
export * from "../../.build/t3code/apps/server/src/echo/EchoHostLive.ts";

const instanceId = ProviderInstanceId.make("codex");
const model = "echo-offline";
const label = "Simulated agent";

// Only the names shown in the interface change. The session opener is the
// fixture's own object, which its registration check requires.
type FixtureDriver = (typeof fixtureDrivers)[number];
const relabel = (driver: FixtureDriver): FixtureDriver => ({
  ...driver,
  metadata: { ...driver.metadata, displayName: label },
  create: (input) =>
    Effect.map(driver.create(input), (instance) => {
      const named = Effect.map(instance.snapshot.getSnapshot, (snapshot): ServerProvider => ({
        ...snapshot,
        models: snapshot.models.map((entry) => ({ ...entry, name: label })),
      }));
      return {
        ...instance,
        displayName: label,
        snapshot: { ...instance.snapshot, getSnapshot: named, refresh: named },
      };
    }),
});

export const BUILT_IN_DRIVERS = Object.freeze(fixtureDrivers.map(relabel));
export const BUILT_IN_USAGE_DRIVERS = Object.freeze([]);

export let createStoryProject: (
  folder: string,
  title: string,
) => Promise<{ environmentId: string; projectId: string }> = async () => {
  throw new Error("The story host has not started.");
};

export const makeEchoHostLive = Effect.gen(function* () {
  const host = yield* fixtureHost;
  const projects = yield* ProjectService;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const projections = yield* ProjectionStoreV2;
  // Use only the active simulated provider's own scoped session against this
  // fixture's guarded loopback endpoint. Never borrow the seeder's authority.
  bindStoryFollowUp(async (thread, wake) => {
    const { appThreadId, providerSessionId, providerInstanceId, driver } = thread;
    if (!appThreadId || !providerSessionId || providerInstanceId !== instanceId) return;
    const base = host.masterLoopbackUrl.replace(/\/+$/u, "");
    if (!/^http:\/\/127\.0\.0\.1:\d+$/u.test(base)) return;
    const directory = resolve(process.cwd(), "projects", wake.stage.project);
    const project = await run(projects.getByWorkspaceRoot(directory));
    if (project._tag === "None") return;
    const prepared = await run(
      prepareEchoSession(projections, appThreadId, providerInstanceId, providerSessionId, driver),
    );
    if (!prepared) return;
    const session = prepared.config;
    try {
      if (
        session.threadId !== appThreadId ||
        session.providerInstanceId !== instanceId ||
        session.endpoint !== base + "/api/echo/mcp"
      )
        return;
      return await continueRollout(
        wake,
        {
          environmentId: host.masterEnvironmentId,
          projectId: project.value.id,
        },
        createDemoClient(base, "").mcp,
        session.authorizationHeader,
      );
    } finally {
      if (prepared.issued) releaseEchoSession(projections, appThreadId, session.providerSessionId);
    }
  });
  // Story projects are empty folders inside the disposable home. A caller can
  // name one but can never point it at a path outside that directory.
  createStoryProject = async (folder, title) => {
    const root = resolve(process.cwd(), "projects");
    const workspaceRoot = resolve(root, folder);
    const inside = relative(root, workspaceRoot);
    if (!inside || inside.startsWith("..") || isAbsolute(inside) || !title.trim()) {
      throw new Error("Invalid story project.");
    }
    mkdirSync(workspaceRoot, { recursive: true });
    const { project } = await run(
      projects.bootstrap({
        commandId: CommandId.make(randomUUID()),
        projectId: ProjectId.make(randomUUID()),
        title,
        defaultModelSelection: { instanceId, model },
        workspaceRoot,
        createWorkspaceRootIfMissing: true,
      }),
    );
    return { environmentId: host.masterEnvironmentId, projectId: project.id };
  };
  return {
    ...host,
    // The seeder temporarily takes the one lease for its Space. Retire the
    // cached provider session it displaces so the next native turn reattaches.
    registerOrchestratorMcp: async (registration) => {
      let providerThread: ThreadId | undefined;
      await host.registerOrchestratorMcp({
        ...registration,
        issue: (session) => {
          const lease = registration.issue(session);
          if (!session.clarification) {
            if (session.providerInstanceId === "test" && providerThread)
              releaseEchoSession(projections, providerThread);
            providerThread = session.providerInstanceId === "test" ? undefined : session.threadId;
          }
          return lease;
        },
      });
    },
    // The recording provider cannot edit files. Story workers that describe a
    // change get the matching sample diff, so reviews and evidence read real data.
    readMasterThreadDiff: async (threadId, runId) =>
      storyDiff(threadId) ?? host.readMasterThreadDiff!(threadId, runId),
    // A real worker hands its structured report back through a tool call, which the
    // recording provider cannot make. The story supplies the report where Echo reads
    // the finished run, so intake, analysis and accounting all run on it unchanged.
    readMasterWorkerRuns: async (query) =>
      (await host.readMasterWorkerRuns!(query)).map((run) => {
        const report = storyReport(query.threadId, run.ordinal);
        if (!report || run.status !== "completed" || run.nativeOutput !== undefined) return run;
        const { nativeOutputPending: _pending, ...rest } = run;
        return {
          ...rest,
          nativeOutput: report,
          sourceDigest: createHash("sha256")
            .update(JSON.stringify([run.sourceDigest ?? null, report]))
            .digest("hex"),
        };
      }),
  } satisfies typeof host;
});
