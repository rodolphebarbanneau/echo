import "../../index.css";
import { emptyEchoState, type EchoClientState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  scopedThreadIdentityKey,
  type Action,
  type ActionId,
  type EffectId,
  type EffectRecord,
  type EnvironmentId,
  type IsoDateTime,
  type RunId,
  type Space,
  type SpaceId,
  type ThreadId,
  type WorkerResult,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { EchoContext, type EchoContextValue } from "../EchoProvider";
import { reportOutcome } from "../orchestrator/work";
import {
  delegatedApproval,
  delegatedReport,
  taskApprovalHistory,
} from "../orchestrator/workerOperation";
import { getClientSettings, updateClientSettings } from "../t3";
import { TaskApprovalSource } from "./TaskApprovalSource";

const spaceId = "guide" as SpaceId;
const ref = { environmentId: "host" as EnvironmentId, threadId: "guide" as ThreadId };
const payload = { ...ref, kind: "send_message", message: "private command" } as const;
const at = "2026-12-18T11:00:00Z" as IsoDateTime;
const approval: Action = {
  ...ref,
  spaceId,
  id: "approval" as ActionId,
  kind: "approval",
  rank: 1,
  source: "orchestrator",
  sourceRef: "proposal",
  dedupeKey: "effect:operation:task:first",
  ask: "Send guidance?",
  summary: "",
  options: [{ id: "approve", label: "Approve", effect: payload }],
  steps: [],
  evidence: [],
  effect: payload,
  payloadDigest: "checked",
  checkId: null,
  recommendation: null,
  snoozedUntil: null,
  status: "resolved",
  resolvedBy: "user",
  resolution: { optionId: "approve" },
  undo: null,
  createdAt: at,
  resolvedAt: "2026-12-18T11:05:00Z" as IsoDateTime,
  deliveryId: "receipt",
};
const receipt: EffectRecord = {
  id: "receipt" as EffectId,
  actionId: approval.id,
  wakeId: null,
  effectClass: "steer",
  kind: payload.kind,
  payload,
  payloadDigest: "checked",
  gateVerdict: "allow",
  gateReason: "private gate reason",
  status: "done",
  t3CommandId: "private command id",
  attempts: 1,
  createdAt: approval.resolvedAt!,
  finishedAt: "2026-12-18T11:06:00Z" as IsoDateTime,
};

function snapshot(record = receipt, revision = 4): EchoClientState {
  return {
    ...emptyEchoState(),
    actions: new Map([[approval.id, approval]]),
    effects: new Map([[record.id, record]]),
    spaces: new Map([[spaceId, { id: spaceId, status: "active" } as Space]]),
    threadAssignments: new Map([
      [
        scopedThreadIdentityKey(ref.environmentId, ref.threadId),
        { ...ref, source: "bind", spaceId, revision },
      ],
    ]),
  };
}

it("shows only the scoped French approval and delivery timestamps, never a claim of completion", async () => {
  const rpc = vi.fn().mockResolvedValue({
    ...ref,
    title: "Guide",
    task: "Vérifier le plan",
    itemId: "plan",
    runId: "source",
    assignmentRevision: 4,
  });
  const mutate = vi.fn();
  const view = (state: EchoClientState) => (
    <EchoContext
      value={
        {
          status: "connected",
          activeHostEnvironmentId: ref.environmentId,
          state,
          rpc,
          mutate,
        } as unknown as EchoContextValue
      }
    >
      <TaskApprovalSource action={approval} />
    </EchoContext>
  );
  const previous = getClientSettings().language;
  try {
    await updateClientSettings({ language: "fr" });
    const state = snapshot();
    await using screen = await render(view(state));
    const summary = screen.getByText("Historique de l’opération · Commande acceptée");
    await summary.click();
    await expect.element(screen.getByText("Approbation demandée")).toBeVisible();
    await expect.element(screen.getByText("Demande approuvée")).toBeVisible();
    await expect.element(screen.getByText(/Ce reçu confirme uniquement/)).toBeVisible();
    expect(Array.from(screen.container.querySelectorAll("time"), (time) => time.dateTime)).toEqual([
      at,
      approval.resolvedAt,
      receipt.finishedAt,
    ]);
    expect(screen.container.textContent).not.toMatch(/private|terminée|réussi/);
    await screen.rerender(view({ ...state, effects: new Map() }));
    await expect
      .element(screen.getByText("Historique de l’opération · Envoi non confirmé"))
      .toBeVisible();
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith(ECHO_RPC_METHODS.actionsApprovalSource, {
      actionId: approval.id,
    });
    await screen.rerender(view(snapshot(receipt, 6)));
    await expect.element(screen.getByText("La tâche d’origine est indisponible.")).toBeVisible();
    await expect.element(screen.getByText(/Historique de l’opération/)).not.toBeInTheDocument();
    expect(mutate).not.toHaveBeenCalled();
  } finally {
    await updateClientSettings({ language: previous });
  }
});

it("keeps decisions, pending delivery, an uncertain receipt and acceptance distinct", () => {
  const status = (state: EchoClientState, action = approval) =>
    taskApprovalHistory(state, action, false).steps.at(-1)?.label;
  expect(status(snapshot(), { ...approval, status: "open" })).toBe("Approval requested");
  expect(status(snapshot(), { ...approval, resolution: { optionId: "dismiss" } })).toBe(
    "Request dismissed",
  );
  const planned = snapshot({ ...receipt, status: "planned", finishedAt: null });
  expect(status(planned)).toBe("Dispatch planned");
  const notice: Action = {
    ...approval,
    id: "notice" as ActionId,
    source: "engine",
    kind: "failed",
    sourceRef: approval.id,
    dedupeKey: "delivery:receipt",
  };
  expect(status({ ...planned, actions: new Map([...planned.actions, [notice.id, notice]]) })).toBe(
    "Delivery unconfirmed",
  );
  expect(status(snapshot({ ...receipt, status: "executing", finishedAt: null }))).toBe(
    "Sending command",
  );
  expect(status(snapshot())).toBe("Command accepted");
  for (const patch of [
    { status: "failed" },
    { gateVerdict: "ask" },
    { actionId: "other" as ActionId },
    { id: "proposal" as EffectId },
    { payloadDigest: "different" },
    { finishedAt: null },
  ] as const) {
    expect(status(snapshot({ ...receipt, ...patch }))).toBe("Delivery unconfirmed");
  }
});

it("links a delegated task to the exact approval and run, even after a newer run on the same thread", () => {
  const state = snapshot();
  const report = {
    ...ref,
    spaceId,
    assignmentRevision: 4,
    runId: "source" as RunId,
  } as WorkerResult;
  const child = { ...report, runId: "child" as RunId, outcome: "partial" };
  const item: WorkerResult["items"][number] = {
    id: "plan",
    kind: "task",
    text: "Check plan",
    disposition: { kind: "delegated", reference: receipt.id, at, reason: "Assigned" },
    execution: { ...ref, runId: child.runId },
  };
  const newer = { ...child, runId: "other" as RunId, outcome: "completed" };
  expect(delegatedApproval(state, report, item)).toBe(approval);
  expect(
    delegatedApproval(snapshot({ ...receipt, payloadDigest: "other" }), report, item),
  ).toBeNull();
  expect(delegatedApproval(snapshot(receipt, 5), report, item)).toBeNull();
  expect(delegatedReport(state, report, item, [newer, child])).toBe(child);
  expect(delegatedReport({ ...state, spaces: new Map() }, report, item, [child])).toBeNull();
  expect(reportOutcome(child, "fr")).toBe("Résultat partiel");
  expect(
    delegatedReport(state, report, item, [
      newer,
      { ...child, coverage: "missing" },
      { ...child, coverage: "unavailable" },
      { ...child, coverage: "empty" },
      { ...child, spaceId: "other" as SpaceId },
      { ...child, assignmentRevision: 3 },
      { ...child, environmentId: "other" as EnvironmentId },
    ]),
  ).toBeNull();
});
