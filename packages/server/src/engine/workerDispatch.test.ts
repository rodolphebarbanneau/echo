import {
  WORKER_REPORT_SCHEMA_TAG,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { expect, it } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";
import { assistanceProposalExpired, proposeAssistance } from "./ActionProposals.ts";
import { WORKER_REPORT_INSTRUCTION } from "./WorkerReport.ts";
import { prepareWorkerEffect, workerDelivery } from "./workerDispatch.ts";

const environmentId = "master" as EnvironmentId;
it("keeps reviews, provider commands, alternate schemas and approved legacy sends unchanged", () => {
  const legacy = {
    kind: "send_message",
    environmentId,
    threadId: "worker" as ThreadId,
    message: "Continue",
  } as const;
  expect(workerDelivery(legacy, false, true)).not.toHaveProperty("outputSchema");
  expect(prepareWorkerEffect(legacy, "review")).toBe(legacy);
  const supplied = { ...legacy, outputSchema: { type: "object" } };
  expect(prepareWorkerEffect(supplied)).toBe(supplied);
  const command = { ...legacy, message: "  /compact" };
  expect(prepareWorkerEffect(command)).toBe(command);
  const planned = prepareWorkerEffect(legacy);
  expect(planned).toMatchObject({ workerReport: WORKER_REPORT_SCHEMA_TAG });
  expect(prepareWorkerEffect(planned).message.split(WORKER_REPORT_INSTRUCTION)).toHaveLength(2);
});

it("expires stale consent and limits empty-Space helpers to the supervised Master workspace", () => {
  const database = new OrchestrationDatabase(":memory:");
  try {
    const store = new OrchestrationStore(database, new ChangeFeed());
    const { id } = store.createSpace({ actor: "test", name: "Team", color: "#333333" });
    store.saveEnvironment("test", {
      environmentId,
      role: "master",
      status: "connected",
      name: "Master",
      endpointUrl: "http://127.0.0.1",
      sessionSecretRef: "fixture",
      scopes: [],
      capabilities: [],
      t3Version: null,
      versionWarning: null,
      lastSeenAt: nowIso(),
    });
    const projectId = ("echo_helper_" + id) as ProjectId;
    const offer = (project: ProjectId = projectId) =>
      proposeAssistance(store, "test", id, environmentId, project, "Show settings");
    const first = offer();
    expect(store.getAction(first.actionId)?.effect).toMatchObject({
      projectId,
      environmentId,
      purpose: "helper",
      supervisedAssistance: true,
      runtimeMode: "approval-required",
      workerReport: WORKER_REPORT_SCHEMA_TAG,
    });
    expect(offer().actionId).toBe(first.actionId);
    database.db
      .prepare("UPDATE action SET created_at=? WHERE id=?")
      .run(isoAt(epochMillis() - 16 * 60_000), first.actionId);
    expect(assistanceProposalExpired(store.getAction(first.actionId)!)).toBe(true);
    expect(offer().actionId).not.toBe(first.actionId);
    expect(store.getAction(first.actionId)?.status).toBe("expired");
    expect(() => offer("echo_helper_elsewhere" as ProjectId)).toThrow(/current Project/);
    expect(() => offer("echo_internal_root" as ProjectId)).toThrow(/current Project/);
    store.addSpaceProject("test", id, environmentId, "repo" as ProjectId);
    expect(() => offer()).toThrow(/current Project/);
    expect(offer("repo" as ProjectId).status).toBe("open");
    store.saveEnvironment("test", { ...store.getEnvironment(environmentId)!, status: "retrying" });
    expect(() => offer("repo" as ProjectId)).toThrow(/connected machine/);
  } finally {
    database.close();
  }
});
