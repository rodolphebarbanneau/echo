import {
  EchoRpcError,
  isRouteRecovery,
  routeRecoveryCopy,
  type Action,
  type ActionId,
  type SpaceId,
  type WakeId,
  type WakeRecord,
} from "@echo/contracts";
import { newId, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis, isoAt, nowIso } from "../time.ts";
import { redactCredentials } from "../redaction.ts";
import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import { resolveServerActionLocale } from "./conversationLocale.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import { decisionState } from "./WorkerDependencies.ts";

interface Route {
  id: string;
  space_id: SpaceId;
  message: string;
  wake_id: WakeId | null;
  outcome: string | null;
  outcome_kind: string | null;
  attempts: number;
  return_wake_id: WakeId | null;
  parent_id: string;
  created_at: string;
  completed_at: string | null;
  return_attempts: number;
  returned_at: string | null;
  acknowledgment: string | null;
  disposition_json: string | null;
  expected_response: string | null;
  dependencies_json: string;
  deadline_at: string | null;
}

export interface RouteOptions {
  readonly expectedResponse?: unknown;
  readonly dependsOn?: unknown;
  readonly deadlineAt?: unknown;
  readonly idempotencyKey?: unknown;
}
const requestPrefix = "Routed from Root: ";
const responsePrefix = "Space report: ";
const defaultTimeout = 24 * 60 * 60_000;
const due = (row: Route) => row.deadline_at ?? isoAt(Date.parse(row.created_at) + defaultTimeout);
const dependencies = (row: Route) => JSON.parse(row.dependencies_json) as string[];
const failure = (row: Route) => row.outcome_kind != null && row.outcome_kind !== "reported";
function bounded(value: unknown, limit: number, label: string) {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    throw new Error("Provide a nonempty " + label + " of at most " + limit + " characters.");
  return redactCredentials(value.trim());
}

// Each direction has its own durable receipt. Count only settled turns
// without a disposition against the no-progress budget.
export class RootRoutes {
  private readonly store: OrchestrationStore;
  private readonly dispatcher: WakeDispatcher;
  constructor(store: OrchestrationStore, dispatcher: WakeDispatcher) {
    this.store = store;
    this.dispatcher = dispatcher;
  }
  private get db() {
    return this.store.database.db;
  }
  private row(id: string) {
    return this.db.prepare("SELECT * FROM root_route WHERE id=?").get(id) as unknown as
      | Route
      | undefined;
  }
  private active(id: WakeId | null) {
    const status = id && this.store.getWake(id)?.status;
    return status === "queued" || status === "delivered";
  }

  route(spaceId: SpaceId, message: string, parentId?: string, options: RouteOptions = {}) {
    const request = bounded(message, 16_000, "routed request");
    const expected =
      options.expectedResponse === undefined
        ? "Summarize the result, unresolved decisions and remaining blockers."
        : bounded(options.expectedResponse, 400, "expected response");
    if (parentId !== undefined && !/^[a-zA-Z0-9._:-]{1,128}$/u.test(parentId))
      throw new Error("Use a short, stable parentId for related requests.");
    const refs = options.dependsOn === undefined ? [] : options.dependsOn;
    if (
      !Array.isArray(refs) ||
      refs.length > 12 ||
      refs.some((ref) => typeof ref !== "string" || ref.length > 128)
    )
      throw new Error("Use at most 12 prerequisite route IDs.");
    const links = [...new Set<string>(refs)].sort();
    const id = newId("route");
    const parent = parentId ?? id;
    const deadline =
      options.deadlineAt === undefined
        ? null
        : Date.parse(bounded(options.deadlineAt, 64, "deadline"));
    if (deadline !== null && !Number.isFinite(deadline))
      throw new Error("Use an ISO date for the deadline.");
    const requestKey = sha256Hex(
      options.idempotencyKey === undefined
        ? JSON.stringify([parent, spaceId, request, expected, links, deadline])
        : "key:" + bounded(options.idempotencyKey, 256, "idempotency key"),
    );
    const existing = this.db
      .prepare("SELECT * FROM root_route WHERE request_key=?")
      .get(requestKey) as unknown as Route | undefined;
    if (existing) {
      if (
        existing.space_id !== spaceId ||
        existing.message !== request ||
        existing.expected_response !== expected ||
        (parentId && existing.parent_id !== parentId) ||
        existing.dependencies_json !== JSON.stringify(links) ||
        (deadline !== null && existing.deadline_at !== isoAt(deadline))
      )
        throw new Error("This route key already belongs to a different request.");
      return existing.id;
    }
    if (this.store.getSpace(spaceId)?.status !== "active")
      throw new Error("An active Space is required.");
    if (
      deadline !== null &&
      (deadline <= epochMillis() || deadline > epochMillis() + 7 * defaultTimeout)
    )
      throw new Error("Choose a future response deadline within seven days.");
    // Referencing only existing, immutable children makes dependency cycles impossible.
    if (links.some((ref) => this.row(ref)?.parent_id !== parent))
      throw new Error("Every prerequisite must belong to this Root request.");
    this.db
      .prepare(
        "INSERT INTO root_route(id,space_id,message,created_at,parent_id,request_key,expected_response,dependencies_json,deadline_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        spaceId,
        request,
        nowIso(),
        parent,
        requestKey,
        expected,
        JSON.stringify(links),
        isoAt(deadline ?? epochMillis() + defaultTimeout),
      );
    this.reconcile(this.row(id)!, true);
    return id;
  }

  private dependencyStatus(row: Route) {
    let waiting = false;
    for (const id of dependencies(row)) {
      const prerequisite = this.row(id);
      if (!prerequisite || failure(prerequisite)) return "blocked";
      if (!prerequisite.returned_at) waiting = true;
      if (prerequisite.disposition_json) {
        const { kind, reference } = JSON.parse(prerequisite.disposition_json);
        if (kind === "action") {
          const state = decisionState(this.store, prerequisite.space_id, reference);
          if (state === "stopped" || state === "review") return "blocked";
          if (state === "waiting") waiting = true;
        }
      }
    }
    return waiting ? "waiting" : "ready";
  }
  private state(row: Route) {
    if (row.returned_at) return "acknowledged";
    if (row.outcome !== null) return row.return_attempts >= 2 ? "needs_attention" : "returned";
    return this.dependencyStatus(row) === "ready" ? "pending" : "waiting";
  }
  readRoute(spaceId: SpaceId | null, id: string) {
    const row = this.row(id);
    if (
      !row ||
      (spaceId && (row.space_id !== spaceId || this.store.getSpace(spaceId)?.status !== "active"))
    )
      throw new Error("Unknown route in this Space.");
    const shared = {
      routeId: id,
      state: this.state(row),
      spaceId: row.space_id,
      message: row.message,
      expectedResponse: row.expected_response,
      deadlineAt: due(row),
      outcome: row.outcome,
      outcomeKind: row.outcome_kind ?? (row.outcome ? "reported" : null),
      completedAt: row.completed_at,
      wakeId: row.wake_id,
    };
    // Parent correlations and Root's decision can contain information about
    // other Spaces. Only Root can inspect them.
    if (spaceId) return shared;
    const progress = this.db
      .prepare(
        "SELECT count(*) AS total,count(outcome) AS responded,count(returned_at) AS acknowledged FROM root_route WHERE parent_id=?",
      )
      .get(row.parent_id);
    return {
      ...shared,
      parentId: row.parent_id,
      dependsOn: dependencies(row),
      progress,
      acknowledgment: row.acknowledgment,
      acknowledgedAt: row.returned_at,
      disposition: row.disposition_json
        ? (JSON.parse(row.disposition_json) as { kind: string; reference?: string })
        : null,
    };
  }
  private complete(row: Route, kind: string, outcome: string) {
    const saved = this.db
      .prepare(
        "UPDATE root_route SET outcome=?,outcome_kind=?,completed_at=? WHERE id=? AND outcome IS NULL",
      )
      .run(outcome, kind, nowIso(), row.id);
    if (saved.changes)
      this.dispatcher.enqueueWake({ spaceId: null, reason: responsePrefix + row.id });
  }
  respond(spaceId: SpaceId, id: string, outcome: string, kind: unknown = "reported") {
    if (kind !== "reported" && kind !== "partial" && kind !== "blocked" && kind !== "failed")
      throw new Error("Provide a supported response status.");
    const response = bounded(outcome, 1500, "response");
    const row = this.row(id);
    if (!row || spaceId !== row.space_id || this.store.getSpace(spaceId)?.status !== "active")
      throw new Error("Unknown route in this Space.");
    if (row.outcome !== null) {
      if (row.outcome !== response || (row.outcome_kind ?? "reported") !== kind)
        throw new Error("This request already has a terminal outcome.");
      return this.readRoute(spaceId, id);
    }
    if (Date.parse(due(row)) <= epochMillis() || this.dependencyStatus(row) !== "ready") {
      this.reconcile(row);
      throw new Error("This request has expired or its prerequisites are incomplete.");
    }
    this.complete(row, kind, response);
    return this.readRoute(spaceId, id);
  }

  acknowledge(
    target: string | Action,
    reason: string,
    kind: unknown = "conclusion",
    reference?: unknown,
  ) {
    // Ordinary Root tools address the route itself and retain idempotent acknowledgment.
    // A user decision instead belongs to one failed return attempt.
    if (typeof target === "string") return this.acknowledgeOutcome(target, reason, kind, reference);
    return this.store.atomic(() =>
      this.acknowledgeOutcome(this.recoveryId(target), reason, kind, reference),
    );
  }

  private acknowledgeOutcome(id: string, reason: string, kind: unknown, reference?: unknown) {
    const row = this.row(id);
    const explanation = bounded(reason, 500, "disposition");
    if (
      !row ||
      explanation.length < 12 ||
      /^(?:done|complete[dm]?|ok|reviewed|received|noted|handled|acknowledged|reported|report received|no action|no follow.up|all good)[.! ]*$/iu.test(
        explanation,
      )
    )
      throw new Error("Read the Space response and explain the next step or conclusion.");
    if (
      kind !== "conclusion" &&
      kind !== "follow_up" &&
      kind !== "action" &&
      kind !== "dependency" &&
      kind !== "cancelled"
    )
      throw new Error("Choose a supported route disposition.");
    const ref = reference === undefined ? undefined : bounded(reference, 128, "reference");
    const disposition = JSON.stringify({ kind, reference: ref });
    if (row.returned_at) {
      if (
        row.acknowledgment !== explanation ||
        (row.disposition_json ?? JSON.stringify({ kind: "conclusion" })) !== disposition
      )
        throw new Error("This response already has a disposition.");
      return { routeId: row.id, acknowledgedAt: row.returned_at };
    }
    if (kind === "cancelled" ? row.outcome !== null : row.outcome === null)
      throw new Error("Cancel only pending requests and acknowledge only returned outcomes.");
    if (kind === "follow_up" || kind === "dependency") {
      const other = ref && this.row(ref);
      if (
        !other ||
        other.id === id ||
        other.parent_id !== row.parent_id ||
        failure(other) ||
        (kind === "dependency" && !dependencies(row).includes(other.id))
      )
        throw new Error("Reference a related route in the same Root request.");
    } else if (kind === "action") {
      const action = ref && this.store.actions.getAction(ref as ActionId);
      if (
        !action ||
        action.spaceId !== row.space_id ||
        action.createdAt < row.created_at ||
        !["open", "snoozed"].includes(action.status)
      )
        throw new Error("Reference a current Action from the responding Space.");
    } else if (ref) throw new Error("This disposition does not take a reference.");
    const at = nowIso();
    this.store.atomic(() => {
      if (kind === "cancelled")
        this.db
          .prepare(
            "UPDATE root_route SET completed_at=?,outcome_kind='cancelled',outcome=? WHERE id=? AND outcome IS NULL",
          )
          .run(at, "Root stopped coordination. Already accepted work may still be running.", id);
      const changed = this.db
        .prepare(
          "UPDATE root_route SET returned_at=?,acknowledgment=?,disposition_json=? WHERE id=? AND returned_at IS NULL AND outcome IS NOT NULL",
        )
        .run(at, explanation, disposition, id);
      if (!changed.changes) throw new Error("The response changed. Read the current outcome.");
      const action = this.store.actions.findActionByDedupeKey(this.recoveryKey(row));
      if (
        action &&
        isRouteRecovery(action) &&
        action.sourceRef === row.id &&
        (action.status === "open" || action.status === "snoozed")
      )
        this.store.actions.updateAction(
          "system:worker_report",
          { ...action, status: "dismissed", snoozedUntil: null, resolvedAt: at },
          "action.dismissed",
        );
    });
    return { routeId: id, acknowledgedAt: at };
  }

  private recoveryKey(row: Route) {
    return "route-recovery:" + row.id + ":" + row.return_wake_id;
  }
  private recoveryId(action: Action) {
    const row = action.sourceRef && this.row(action.sourceRef);
    if (
      !row ||
      !isRouteRecovery(action) ||
      row.returned_at !== null ||
      row.outcome === null ||
      row.return_attempts < 2 ||
      !row.return_wake_id ||
      action.dedupeKey !== this.recoveryKey(row)
    )
      throw new EchoRpcError({
        code: "conflict",
        reason:
          "Root already handled this response or a newer review replaced it. Refresh the request.",
      });
    return row.id;
  }

  resumeRoute(target: string | Action) {
    this.store.atomic(() => {
      const id = typeof target === "string" ? target : this.recoveryId(target);
      const changed = this.db
        .prepare(
          "UPDATE root_route SET return_attempts=0,return_wake_id=NULL WHERE id=? AND returned_at IS NULL AND outcome IS NOT NULL",
        )
        .run(id);
      if (!changed.changes)
        throw new EchoRpcError({
          code: "conflict",
          reason: "This response is no longer waiting for Root review.",
        });
    });
  }

  delivered(wake: WakeRecord, reasons: readonly string[]) {
    for (const reason of reasons) {
      if (wake.spaceId && reason.startsWith(requestPrefix))
        this.db
          .prepare("UPDATE root_route SET wake_id=? WHERE id=? AND space_id=? AND outcome IS NULL")
          .run(wake.id, reason.slice(requestPrefix.length), wake.spaceId);
      if (!wake.spaceId && reason.startsWith(responsePrefix))
        this.db
          .prepare(
            "UPDATE root_route SET return_wake_id=? WHERE id=? AND returned_at IS NULL AND outcome IS NOT NULL",
          )
          .run(wake.id, reason.slice(responsePrefix.length));
    }
  }
  settled(wake: WakeRecord) {
    if (wake.status !== "settled") return;
    if (wake.spaceId)
      this.db
        .prepare("UPDATE root_route SET attempts=attempts+1 WHERE wake_id=? AND outcome IS NULL")
        .run(wake.id);
    else
      this.db
        .prepare(
          "UPDATE root_route SET return_attempts=return_attempts+1 WHERE return_wake_id=? AND returned_at IS NULL",
        )
        .run(wake.id);
  }

  // A queued request may have become terminal while a provider was busy.
  // undefined means an unrelated wake. null retires a stale route receipt.
  forWake(spaceId: SpaceId | null, reason: string) {
    const match = /^(Routed from Root|Space report): (route_[\w-]+)$/u.exec(reason);
    if (!match) return undefined;
    const row = this.row(match[2]!);
    if (!row || row.returned_at || Boolean(spaceId) !== (match[1] === "Routed from Root"))
      return null;
    if (
      spaceId &&
      (spaceId !== row.space_id ||
        row.outcome !== null ||
        row.attempts >= 2 ||
        Date.parse(due(row)) <= epochMillis() ||
        this.dependencyStatus(row) !== "ready" ||
        this.active(row.wake_id))
    )
      return null;
    if (
      !spaceId &&
      (row.outcome === null || row.return_attempts >= 2 || this.active(row.return_wake_id))
    )
      return null;
    return {
      routeId: row.id,
      spaceId: row.space_id,
      ...(!spaceId ? { parentId: row.parent_id, outcomeKind: row.outcome_kind } : {}),
      retry: Boolean(spaceId ? row.attempts : row.return_attempts),
      excerpt: cutUtf16Safe(spaceId ? row.message : row.outcome!, 600),
    };
  }

  recover() {
    const rows = this.db
      .prepare("SELECT * FROM root_route WHERE returned_at IS NULL ORDER BY rowid")
      .all() as unknown as Route[];
    for (const row of rows) this.reconcile(row);
  }
  private reconcile(row: Route, immediate = false) {
    if (row.outcome !== null) {
      if (this.active(row.return_wake_id)) return;
      if (row.return_attempts >= 2) {
        this.requestReview(row);
        return;
      }
    } else {
      const space = this.store.getSpace(row.space_id);
      if (space?.status !== "active")
        return this.complete(
          row,
          "unavailable",
          space
            ? "This Space was archived. Review the request before routing again."
            : "This Space was removed. Its work could not be confirmed.",
        );
      if (Date.parse(due(row)) <= epochMillis())
        return this.complete(
          row,
          "expired",
          "The response deadline passed. Check for accepted work before routing again.",
        );
      const status = this.dependencyStatus(row);
      if (status === "blocked")
        return this.complete(
          row,
          "blocked",
          "A prerequisite Space could not return a result. Review the dependent request before retrying.",
        );
      if (status === "waiting" || this.active(row.wake_id)) return;
      if (row.attempts >= 2)
        return this.complete(
          row,
          "unanswered",
          "The Space did not return an outcome after two turns. Check its outstanding work before retrying.",
        );
    }
    const scope = row.outcome === null ? row.space_id : null;
    const reason = (scope ? requestPrefix : responsePrefix) + row.id;
    if (!this.dispatcher.hasReason(scope, reason))
      this.dispatcher.enqueueWake({ spaceId: scope, reason, immediate });
  }

  private requestReview(route: Route) {
    const key = this.recoveryKey(route);
    const action = this.store.actions.findActionByDedupeKey(key);
    if (action) {
      if (action.status === "dismissed" && isRouteRecovery(action) && action.sourceRef === route.id)
        this.acknowledge(action, "User dismissed the request for further coordination.");
      return;
    }
    const spaceName = this.store.getSpace(route.space_id)?.name ?? null;
    const locale = resolveServerActionLocale(this.store, {
      spaceId: null,
      primaryTexts: [route.message, route.outcome],
      secondaryTexts: [spaceName],
    });
    const copy = routeRecoveryCopy(spaceName, route.outcome ?? "", locale);
    this.store.actions.upsertAction("system:worker_report", {
      spaceId: null,
      checkId: null,
      environmentId: null,
      threadId: null,
      source: "engine",
      sourceRef: route.id,
      dedupeKey: key,
      kind: "failed",
      rank: 14,
      ask: copy.ask,
      summary: copy.summary,
      options: copy.options,
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });
  }
}
