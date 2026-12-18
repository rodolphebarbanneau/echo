import type { SpaceId } from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { nowIso } from "../time.ts";
import { evaluateDeliveryGate } from "./ActionGate.ts";

export interface DeliveryStep {
  readonly id: string;
  readonly capability: string;
  readonly permission: string;
  readonly account: string;
  readonly target: string;
  readonly revision: string;
  // Hash of the final payload, never authorization or the provider's raw response.
  readonly payloadHash: string;
  readonly dependencies: readonly string[];
}

type Status = "pending" | "blocked" | "review" | "stopped" | "unknown" | "failed" | "verified";
export interface DeliveryReceipt {
  readonly step: DeliveryStep;
  readonly digest: string;
  /** Includes all dispatch claims for this step, across payload revisions. */
  readonly attemptCount: number;
  readonly status: Status;
  readonly detail: string | null;
  readonly reference: string | null;
  readonly route: string | null;
}
interface Evidence {
  reference: string;
  account: string;
  target: string;
  payloadHash: string;
}
export interface DeliveryAdapter {
  readonly route: string;
  readonly capability: string;
  ready(step: DeliveryStep): Promise<boolean>;
  execute(
    step: DeliveryStep,
    idempotencyKey: string,
  ): Promise<
    | { kind: "accepted"; reference: string }
    | { kind: "rejected"; reason: string }
    | { kind: "unknown" }
  >;
  // A negative lookup is not proof of non-delivery. Only a verified match releases dependents.
  verify(step: DeliveryStep, reference: string | null): Promise<Evidence | null>;
}

interface Run {
  actor: string;
  authorize: (step: DeliveryStep) => "allow" | "ask" | "refuse";
  approved?: ReadonlySet<string>;
  retry?: boolean;
  reconcileOnly?: boolean;
  references?: ReadonlyMap<string, string>;
  selected?: ReadonlySet<string>;
  onVerified?: (receipt: DeliveryReceipt) => void;
}

export class DeliveryPlan {
  private readonly adapters: DeliveryAdapter[] = [];
  private readonly db;
  private readonly store: OrchestrationStore;
  private readonly space: SpaceId;
  private readonly request: string;
  constructor(store: OrchestrationStore, space: SpaceId, request: string) {
    this.store = store;
    this.space = space;
    this.request = request;
    this.db = store.database.db;
  }
  register(adapter: DeliveryAdapter) {
    this.adapters.push(adapter);
    return this;
  }

  save(steps: readonly DeliveryStep[], initial: "pending" | "review" = "pending") {
    const nodes = new Map(steps.map((s) => [s.id, s]));
    const visited = new Set<string>();
    const visiting = new Set<string>();
    function visit(id: string) {
      if (visited.has(id)) return;
      const step = nodes.get(id);
      if (!step || visiting.has(id)) throw new Error("Missing or circular plan dependency.");
      visiting.add(id);
      step.dependencies.forEach(visit);
      visiting.delete(id);
      visited.add(id);
    }
    if (!steps.length || nodes.size !== steps.length)
      throw new Error("Expected distinct plan steps.");
    steps.forEach((s) => visit(s.id));
    this.store.atomic(() => {
      // save replaces the requested set. Keep the audit trail and never
      // release an outstanding claim just because the user narrowed scope.
      for (const prior of this.list()) {
        if (!nodes.has(prior.step.id) && !["verified", "stopped", "unknown"].includes(prior.status))
          this.change(prior, "stopped", "removed");
      }
      for (const id of visited) {
        const step = nodes.get(id)!;
        const spec = canonicalJson(step);
        const digest = sha256Hex(canonicalJson([this.space, this.request, step]));
        const prior = this.get(id);
        if (prior?.digest === digest) continue;
        if (prior && ["verified", "stopped", "unknown"].includes(prior.status))
          throw new Error("This delivery cannot be replaced.");
        this.db
          .prepare(`INSERT INTO plan_step(space_id,request_id,step_id,spec_json,digest,status,updated_at)
       VALUES(?,?,?,?,?,?,?) ON CONFLICT(space_id,request_id,step_id) DO UPDATE SET
       spec_json=excluded.spec_json,digest=excluded.digest,status=excluded.status,detail=NULL,reference=NULL,route=NULL,updated_at=excluded.updated_at`)
          .run(this.space, this.request, id, spec, digest, initial, nowIso());
      }
    });
    return this.list();
  }

  private get(id: string): DeliveryReceipt | null {
    const row = this.db
      .prepare(`SELECT s.*, (SELECT count(*) FROM plan_attempt a
        WHERE a.space_id=s.space_id AND a.request_id=s.request_id AND a.step_id=s.step_id) AS attempts
        FROM plan_step s WHERE s.space_id=? AND s.request_id=? AND s.step_id=?`)
      .get(this.space, this.request, id);
    if (!row) return null;
    return {
      step: JSON.parse(String(row.spec_json)) as DeliveryStep,
      digest: String(row.digest),
      attemptCount: Number(row.attempts),
      status: row.status as Status,
      detail: row.detail as string | null,
      reference: row.reference as string | null,
      route: row.route as string | null,
    };
  }

  list() {
    return this.db
      .prepare("SELECT step_id FROM plan_step WHERE space_id=? AND request_id=? ORDER BY rowid")
      .all(this.space, this.request)
      .map((r) => this.get(String(r.step_id))!);
  }

  // A review is scoped to one account and permission. Step digests bind the
  // selected targets individually so changing one never approves its siblings.
  reviewGroups(receipts = this.list()) {
    const groups = new Map<string, DeliveryReceipt[]>();
    for (const row of receipts) {
      if (row.status !== "review") continue;
      const key = canonicalJson([row.step.account, row.step.permission, row.step.capability]);
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    return [...groups.values()];
  }

  private change(
    row: DeliveryReceipt,
    status: Status,
    detail: string | null = null,
    route = row.route,
    reference = row.reference,
  ) {
    const res = this.db
      .prepare(`UPDATE plan_step SET status=?,detail=?,route=?,reference=?,updated_at=?
    WHERE space_id=? AND request_id=? AND step_id=? AND digest=? AND status=? AND reference IS ?
      AND (SELECT count(*) FROM plan_attempt a WHERE a.space_id=plan_step.space_id
        AND a.request_id=plan_step.request_id AND a.step_id=plan_step.step_id)=?`)
      .run(
        status,
        detail,
        route,
        reference,
        nowIso(),
        this.space,
        this.request,
        row.step.id,
        row.digest,
        row.status,
        row.reference,
        row.attemptCount,
      );
    if (!res.changes) throw new Error("Plan changed. Refresh to see the current result.");
    return { ...row, status, detail, route, reference };
  }

  stop(id: string) {
    const row = this.get(id);
    if (row && !["verified", "stopped", "unknown"].includes(row.status))
      this.change(row, "stopped");
  }

  async run(input: Run) {
    const visited = new Set<string>();
    const advance = async (id: string): Promise<void> => {
      if (visited.has(id)) return;
      visited.add(id);
      const item = this.get(id);
      if (!item || item.status === "verified" || item.status === "stopped") return;
      for (const dep of item.step.dependencies) await advance(dep);
      if (input.selected && !input.selected.has(id)) return;
      if (item.status === "failed" && !input.retry && !input.reconcileOnly) return;
      // Neither a read nor an interrupted retry may turn a known refusal
      // into a pending step eligible for automatic execution.
      const defer = (reason: string) => {
        if (input.reconcileOnly || item.status === "unknown") return;
        this.change(
          item,
          item.status === "failed" ? "failed" : reason === "approval" ? "review" : "blocked",
          reason,
        );
      };
      const step = item.step;
      if (
        item.status !== "unknown" &&
        step.dependencies.some((dep) => this.get(dep)?.status !== "verified")
      ) {
        defer("prerequisite");
        return;
      }
      const routes = this.adapters.filter((a) => a.capability === step.capability);
      const gate = () =>
        evaluateDeliveryGate(
          input.authorize(step),
          input.approved?.has(item.digest) === true,
          Boolean(this.store.automationPause),
        );
      if (gate() === "refuse" && item.status !== "unknown" && !input.reconcileOnly) {
        defer("denied");
        return;
      }
      let active: DeliveryAdapter | undefined;
      for (const route of routes) {
        if (await route.ready(step).catch(() => false)) {
          active = route;
          break;
        }
      }
      if (!active) {
        defer("connection");
        return;
      }
      const adapter = active;
      let current = item;
      const finish = (
        status: Status,
        detail: string | null,
        ref = current.reference,
        attemptStatus: Status | "accepted" = status,
      ) => {
        this.store.atomic(() => {
          const receipt = this.change(current, status, detail, adapter.route, ref);
          // Reconciliation can run in another process. Settle the durable
          // claim, leaving prior failures and external-only matches untouched.
          if (current.status === "unknown")
            this.db
              .prepare(`UPDATE plan_attempt SET status=?,reference=?,updated_at=?
                WHERE id=(SELECT id FROM plan_attempt WHERE space_id=? AND request_id=?
                  AND step_id=? ORDER BY id DESC LIMIT 1)
                AND digest=? AND status IN ('dispatching','accepted','unknown')`)
              .run(attemptStatus, ref, nowIso(), this.space, this.request, id, item.digest);
          if (status === "verified") input.onVerified?.(receipt);
          current = receipt;
        });
      };
      const reconcile = async (ref: string | null) => {
        const proof = await adapter.verify(step, ref).catch(() => null);
        if (
          !proof ||
          !proof.reference ||
          (ref && proof.reference !== ref) ||
          proof.account !== step.account ||
          proof.target !== step.target ||
          proof.payloadHash !== step.payloadHash
        )
          return false;
        const used = this.db
          .prepare("SELECT 1 FROM plan_step WHERE space_id=? AND reference=? AND status='verified'")
          .get(this.space, proof.reference);
        if (used) return false;
        finish("verified", null, proof.reference);
        return true;
      };
      if (item.status === "unknown" || input.reconcileOnly) {
        await reconcile(item.reference ?? input.references?.get(id) ?? null);
        return;
      }
      const verdict = gate();
      if (verdict !== "allow") {
        defer(verdict === "refuse" ? "denied" : "approval");
        return;
      }
      // Claim and journal before calling an adapter. Death at any point after this
      // commit requires reconciliation, even when no response reached SQLite.
      this.store.atomic(() => {
        current = this.change(item, "unknown", "awaiting_confirmation", adapter.route);
        const ts = nowIso();
        this.db
          .prepare(`INSERT INTO plan_attempt(space_id,request_id,step_id,digest,route,actor,status,started_at,updated_at)
      VALUES(?,?,?,?,?,?,'dispatching',?,?)`)
          .run(this.space, this.request, id, item.digest, adapter.route, input.actor, ts, ts);
        current = { ...current, attemptCount: current.attemptCount + 1 };
      });
      const result = await adapter
        .execute(step, item.digest)
        .catch(() => ({ kind: "unknown" as const }));
      if (result.kind === "rejected") {
        finish("failed", result.reason);
        return;
      }
      if (result.kind === "accepted") {
        finish("unknown", "accepted", result.reference, "accepted");
      }
      if (!(await reconcile(current.reference))) finish("unknown", "awaiting_confirmation");
    };
    for (const item of this.list()) await advance(item.step.id);
    return this.list();
  }
}
