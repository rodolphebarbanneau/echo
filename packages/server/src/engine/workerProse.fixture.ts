// oxlint-disable effecttsgo/node-builtin-import -- Isolated SQLite fixture with optional cold reload.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { onTestFinished } from "vite-plus/test";
import type { EnvironmentId, FleetEvent, FleetEventId, RunId, ThreadId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import { analyzeEvidence } from "./WorkerAnalysis.ts";
import { WorkerInbox } from "./WorkerInbox.ts";
import { parseWorkerReport } from "./WorkerReport.ts";

export function fixture({ persistent = false } = {}) {
  const dir = persistent ? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-prose-")) : undefined;
  const path = dir ? Path.join(dir, "reports.sqlite") : ":memory:";
  let database: OrchestrationDatabase | undefined;
  onTestFinished(() => {
    database?.close();
    if (dir) Fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  function open() {
    database = new OrchestrationDatabase(path);
    const store = new OrchestrationStore(database, new ChangeFeed());
    const wakes: Parameters<WakeDispatcher["enqueueWake"]>[0][] = [];
    const dispatcher: Pick<WakeDispatcher, "hasEvent" | "enqueueWake"> = {
      hasEvent: () => false,
      enqueueWake: (wake) => {
        wakes.push(wake);
      },
    };
    const inbox = new WorkerInbox(store, dispatcher as WakeDispatcher);
    return { store, inbox, wakes };
  }

  function reopen() {
    if (!persistent) throw new Error("Cold reload requires an on-disk fixture.");
    database?.close();
    database = undefined;
    return open();
  }

  const { store, inbox } = open();
  const spaceId = store.createSpace({ actor: "test", name: "Prose", color: "#123" }).id;
  const environmentId = "local" as EnvironmentId;
  const threadId = "thread" as ThreadId;
  store.fleet.saveEnvironment("test", {
    environmentId,
    name: "Local",
    role: "worker",
    endpointUrl: "http://localhost",
    status: "connected",
    sessionSecretRef: "fixture",
    t3Version: null,
    scopes: ["orchestration:read", "orchestration:operate"],
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  });
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const revision = store.getThreadAssignment(environmentId, threadId)!.revision;

  async function runBothPasses(id: string, latestReply: string, nativeOutput?: unknown) {
    const parsed = parseWorkerReport(latestReply, "completed", false, nativeOutput);
    const event: FleetEvent = {
      environmentId,
      threadId,
      type: "run_settled",
      runId: id as RunId,
      id: id as FleetEventId,
      dedupeKey: id,
      observedAt: "2026-03-01T00:00:00Z",
      processedAt: null,
      payload: {
        latestReply,
        nativeOutput,
        status: "completed",
        spaceId,
        assignmentRevision: revision,
      },
    };
    store.recordFleetEvent(event);
    inbox.capture(spaceId, event, "Guide work");
    const analysis = await analyzeEvidence({
      spaceId,
      evidence: latestReply,
      signal: new AbortController().signal,
    });
    if (inbox.read(spaceId, id).analysis === "pending") {
      inbox.analysisResult(
        {
          kind: "analysis",
          source_id: id,
          space_id: spaceId,
          owner_revision: revision,
          attempts: 1,
          generation: 1,
        },
        event,
        analysis,
      );
    }
    const saved = inbox.read(spaceId, id);
    const actions = store.actions.listActions().filter((action) => action.sourceRef === id);
    const storedEvent = store.database.db
      .prepare("SELECT payload_json FROM fleet_event WHERE id=?")
      .get(id) as { payload_json: string } | undefined;
    return {
      parsed,
      analysis,
      saved,
      actions,
      sourcePreserved: storedEvent ? JSON.parse(storedEvent.payload_json).latestReply : undefined,
    };
  }

  return { store, spaceId, inbox, runBothPasses, reopen };
}
