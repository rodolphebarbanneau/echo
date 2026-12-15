// Private test composition. Imported only in the IPC child, never by the normal server.
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import * as Effect from "../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as PubSub from "../../.build/t3code/apps/server/node_modules/effect/dist/PubSub.js";
import * as Ref from "../../.build/t3code/apps/server/node_modules/effect/dist/Ref.js";
import * as Schema from "../../.build/t3code/apps/server/node_modules/effect/dist/Schema.js";
import * as Stream from "../../.build/t3code/apps/server/node_modules/effect/dist/Stream.js";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerProvider,
} from "../../.build/t3code/packages/contracts/src/index.ts";
import type {
  ProviderDriver,
  ProviderInstance,
} from "../../.build/t3code/packages/provider-core/src/server/driver.ts";
import type {
  ProviderAdapterV2Event,
  ProviderAdapterV2SessionRuntime,
} from "../../.build/t3code/packages/provider-core/src/server/ProviderAdapter.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "../../.build/t3code/packages/provider-core/src/server/maintenanceResolver.ts";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../.build/t3code/apps/server/src/orchestration-v2/testkit/CapturingCodexAdapter.ts";
import { ProjectService } from "../../.build/t3code/apps/server/src/project/ProjectService.ts";
import { ProviderInstanceRegistry } from "../../.build/t3code/apps/server/src/provider/ProviderInstanceRegistry.ts";
import { makeEchoHostLive as liveHost } from "../../.build/t3code/apps/server/src/echo/EchoHostLive.ts";
import type { EchoHost } from "../../.build/t3code/packages/echo-server/src/index.ts";
import { SpaceId } from "../../.build/t3code/packages/echo-contracts/src/ids.ts";
import { analyzeEvidence } from "../../.build/t3code/packages/echo-server/src/engine/WorkerAnalysis.ts";
export * from "../../.build/t3code/apps/server/src/echo/EchoHostLive.ts";

type Registration = Parameters<EchoHost["registerOrchestratorMcp"]>[0];
const reviewSources = new Set<string>();
export let bootstrapReviewProject: () => Promise<{ environmentId: string; projectId: string }>;
const registrations = new Map<string, Registration>();
const leases = new Map<string, ReturnType<Registration["issue"]>>();
const fixtureAdapters = new WeakSet<ProviderInstance["orchestrationAdapter"]["openSession"]>();
const driverKind = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const model = "echo-offline";
const swarm = process.env.ECHO_SWARM_FIXTURE === "1";
const agentLabel = "Simulated agent";
const answer = "Fixture answer for the offline UI test.";

function record(counter: string) {
  if (!process.connected || !process.send) throw new Error("Offline fixture disconnected.");
  process.send({ type: "fixture.count", counter });
}

export function leaseFor(workspace: string) {
  const path = resolve(workspace);
  const scope = registrations.get(path);
  if (!scope) throw new Error("Fixture workspace has not been registered.");
  leases.get(path)?.revoke();
  const id = randomUUID();
  const lease = scope.issue({
    threadId: ThreadId.make("test-" + id),
    providerInstanceId: "test",
    providerSessionId: id,
    clarification: false,
    activeRun: async () => (leases.get(path) === lease ? RunId.make(id) : null),
  });
  leases.set(path, lease);
  record("leases");
  return "Bearer " + lease.token;
}

export function revokeLeases() {
  for (const lease of leases.values()) lease.revoke();
  leases.clear();
}

/** Only the swarm can request an open turn. Emit a terminal event only
 * after T3 actually asks this adapter to interrupt that provider turn. */
function withSwarmTurns(
  session: ProviderAdapterV2SessionRuntime,
  held: ProviderAdapterV2SessionRuntime,
) {
  return Effect.gen(function* () {
    const endings = yield* PubSub.unbounded<ProviderAdapterV2Event>();
    const running = new Map<string, number>();
    const starts = Stream.map(held.events, (event) => {
      if (event.type === "provider_turn.updated")
        running.set(event.providerTurn.id, event.providerTurn.ordinal);
      return event;
    });
    return {
      ...session,
      events: Stream.merge(session.events, Stream.merge(starts, Stream.fromPubSub(endings))),
      startTurn: (turn) =>
        (turn.message.text.startsWith("[swarm:hold]") ? held : session).startTurn(turn),
      interruptTurn: ({ providerThread, providerTurnId }) =>
        Effect.gen(function* () {
          const runOrdinal = running.get(providerTurnId);
          if (!runOrdinal) return;
          running.delete(providerTurnId);
          yield* PubSub.publish(endings, {
            type: "turn.terminal",
            driver: driverKind,
            providerTurnId,
            providerThreadId: providerThread.id,
            runOrdinal,
            status: "interrupted",
            failure: null,
            threadDisposition: "reusable",
          });
        }),
    } satisfies ProviderAdapterV2SessionRuntime;
  });
}

// The upstream test adapter emits provider turns, completed assistant items and
// terminal events through T3's real session manager. It never opens a CLI.
export function makeOfflineDriver(now: () => string): ProviderDriver<{}> {
  return {
    driverKind,
    metadata: { displayName: agentLabel, supportsMultipleInstances: false },
    configSchema: Schema.Struct({}),
    defaultConfig: () => ({}),
    create: (input) =>
      Effect.gen(function* () {
        if (input.instanceId !== instanceId || !input.enabled)
          return yield* Effect.die("Invalid fixture instance.");
        const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const options = { response: answer, modelSelection: { instanceId, model } };
        const adapter = makeCapturingCodexAdapter(captured, options);
        // The native test adapter publishes "running" and forks the completion
        // for held turns. Interrupt only that synthetic completion task. The
        // actual run must still be cancelled through Echo and T3.
        const held = swarm
          ? makeCapturingCodexAdapter(captured, { ...options, holdTurn: Effect.interrupt })
          : null;
        const openSession: ProviderInstance["orchestrationAdapter"]["openSession"] = (request) =>
          Effect.gen(function* () {
            record("sessions");
            const base = yield* adapter.openSession(request);
            const session = held
              ? yield* withSwarmTurns(base, yield* held.openSession(request))
              : base;
            return {
              ...session,
              startTurn: (turn: Parameters<typeof session.startTurn>[0]) =>
                Effect.gen(function* () {
                  if (turn.message.text.includes("Produce the offline review fixture change.")) {
                    reviewSources.add(turn.threadId);
                  }
                  if (swarm) {
                    // Observe the actual native turn handed to the adapter. Never export the prompt.
                    process.send?.({
                      type: "fixture.turn",
                      threadId: turn.threadId,
                      runId: turn.runId,
                      selection: turn.modelSelection,
                    });
                  }
                  yield* session.startTurn(turn);
                  yield* Ref.set(captured, []); // discard prompts immediately
                  record("requests");
                  if (turn.message.text.includes("follow_through: Goal [")) record("retries");
                  if (turn.message.text.includes("Review the changes produced by thread"))
                    record("reviews");
                  record(
                    turn.threadId.startsWith("thr_clarification_")
                      ? "clarifications"
                      : turn.message.createdBy === "agent"
                        ? "wakes"
                        : "nativeTurns",
                  );
                }),
            };
          });
        fixtureAdapters.add(openSession);
        const snapshot: ServerProvider = {
          instanceId,
          driver: driverKind,
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: now(),
          models: [
            { slug: model, name: agentLabel, isCustom: false, capabilities: null },
            ...(swarm
              ? ["worker", "review", "action", "orchestrator"].map((role) => ({
                  slug: `echo-${role}`,
                  name: `Simulated ${role}`,
                  isCustom: false,
                  capabilities: {
                    optionDescriptors: [
                      {
                        type: "select" as const,
                        id: "reasoningEffort",
                        role: "reasoning" as const,
                        label: "Effort",
                        options: [
                          { id: "low", label: "Low" },
                          { id: "high", label: "High" },
                        ],
                      },
                      { type: "boolean" as const, id: "fastMode", label: "Fast mode" },
                    ],
                  },
                }))
              : []),
          ],
          skills: [],
          slashCommands: [],
          setup: { canInstall: false, canAuthenticate: false },
        };
        return {
          instanceId,
          driverKind,
          displayName: agentLabel,
          enabled: true,
          continuationIdentity: { driverKind, continuationKey: "echo-offline" },
          orchestrationAdapter: { ...adapter, openSession },
          snapshot: {
            getSnapshot: Effect.succeed(snapshot),
            refresh: Effect.succeed(snapshot),
            streamChanges: Stream.empty,
            applyUsageLimits: () => Effect.void,
            resolveMaintenance: () =>
              Effect.succeed(
                makeManualOnlyProviderMaintenanceCapabilities({
                  provider: driverKind,
                  packageName: null,
                }),
              ),
          },
          textGeneration: {
            generateThreadTitle: () => Effect.succeed({ title: "Offline conversation" }),
            generateBranchName: () => Effect.succeed({ branch: "offline" }),
            generateCommitMessage: () => Effect.succeed({ subject: "Offline change", body: "" }),
            generatePrContent: () => Effect.succeed({ title: "Offline change", body: "" }),
            generateReviewGuide: () => Effect.die("Review guides unavailable offline."),
            generateTranscriptionPostProcessing: () =>
              Effect.die("Transcription unavailable offline."),
          },
        } satisfies ProviderInstance;
      }),
  };
}

export const BUILT_IN_DRIVERS = Object.freeze([
  makeOfflineDriver(() => "2026-01-01T00:00:00.000Z"),
]);
export const BUILT_IN_USAGE_DRIVERS = Object.freeze([]);

export function verifyRegistration(instances: ReadonlyArray<ProviderInstance>) {
  if (
    instances.length !== 1 ||
    instances[0]?.instanceId !== instanceId ||
    !fixtureAdapters.has(instances[0].orchestrationAdapter.openSession)
  ) {
    record("registrationFailures");
    throw new Error("Offline provider registration failed before engine startup.");
  }
  record("verified");
}

// This effect is evaluated before EchoRoutes constructs or starts the real engine.
export const makeEchoHostLive = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry;
  verifyRegistration(yield* registry.listInstances);
  const host = yield* liveHost;
  const projects = yield* ProjectService;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  // Only private IPC can request this disposable project. No filesystem path
  // from the caller is ever used to create or open a checkout.
  bootstrapReviewProject = async () => {
    const workspaceRoot = resolve(process.cwd(), "review-" + randomUUID());
    mkdirSync(workspaceRoot);
    const { project } = await run(
      projects.bootstrap({
        commandId: CommandId.make(randomUUID()),
        projectId: ProjectId.make(randomUUID()),
        title: "Offline review",
        defaultModelSelection: { instanceId, model },
        workspaceRoot,
        createWorkspaceRootIfMissing: true,
      }),
    );
    return { environmentId: host.masterEnvironmentId, projectId: project.id };
  };
  const analyzeWorkerReport: NonNullable<EchoHost["analyzeWorkerReport"]> = async ({
    evidence,
    signal,
  }) => {
    signal.throwIfAborted();
    record("analyses");
    return {
      complete: true,
      candidates: evidence
        .split("\n")
        .filter(Boolean)
        .map((quote) => ({
          quote,
          kind: "information",
        })),
    };
  };
  // Probe the analyzer boundary in each server fixture. The engine's job and
  // recovery tests separately require automatic dispatch from worker reports.
  yield* Effect.promise(() =>
    analyzeEvidence(
      {
        spaceId: SpaceId.make("offline-analysis"),
        evidence: "All work is done.",
        signal: AbortSignal.timeout(2000),
      },
      analyzeWorkerReport,
    ),
  );
  return {
    ...host,
    analyzeWorkerReport,
    // T3's capturing provider cannot edit files. Supply one synthetic diff
    // for the designated worker and let the real review loop decide to run.
    readMasterThreadDiff: async (threadId, runId) => {
      if (!reviewSources.has(threadId)) return host.readMasterThreadDiff!(threadId, runId);
      return {
        repository: "fixture",
        fromBranch: "fixture",
        toBranch: "main",
        additions: 1,
        deletions: 0,
        files: [{ path: "fixture.txt", additions: 1, deletions: 0 }],
        patch: "--- /dev/null\n+++ b/fixture.txt\n@@ -0,0 +1 @@\n+fixture\n",
        truncated: false,
      };
    },
    registerOrchestratorMcp: async (registration: Registration) => {
      await host.registerOrchestratorMcp(registration);
      registrations.set(resolve(registration.workspacePath), registration);
    },
  } satisfies EchoHost;
});
