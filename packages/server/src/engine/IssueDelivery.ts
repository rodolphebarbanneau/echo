import {
  EchoRpcError,
  IssueReviewSelection,
  recordedIssueLinks,
  issueDeliveryLinks,
  isIssueDraftAction,
  parsePublicGitHubIssueUrl,
  readIssueDrafts,
  type Action,
  type ActionId,
  type ActionLocale,
  type IssueReview,
  type SpaceId,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { nowIso } from "../time.ts";
import { DeliveryPlan, type DeliveryReceipt, type DeliveryStep } from "./DeliveryPlan.ts";
import { issueHash, type GitHubIssues, type IssueSnapshot } from "./GitHubIssues.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";

const decodeSelection = Schema.decodeUnknownSync(Schema.Array(IssueReviewSelection));
const conflict = () =>
  new EchoRpcError({
    code: "conflict",
    reason: "The draft or its destination changed. Refresh the review.",
  });
const pending = (a: Action) => a.status === "open" || a.status === "snoozed";
const digest = (value: unknown) => sha256Hex(canonicalJson(value));
const signature = (a: Action) =>
  digest([
    a.spaceId,
    a.sourceRef,
    a.dedupeKey,
    a.reviewRevision,
    a.status,
    readIssueDrafts(a).map((d) => [d.title, d.body]),
  ]);
const key = (id: string, index: number) => id + "/" + String(index);
// An unresolved dispatch survives a process exit, an edited bundle and a new MCP key.
// Examine real attempts as well as manual links. A draft by itself reserves nothing.
function relatedClaims(store: OrchestrationStore, space: SpaceId, target: string, except?: string) {
  const claims = new Map<string, string>();
  for (const action of store.actions.listActions({ spaceId: space })) {
    if (!isIssueDraftAction(action) || action.sourceRef?.toLowerCase() !== target.toLowerCase())
      continue;
    const drafts = readIssueDrafts(action);
    for (const link of recordedIssueLinks(action)) {
      const d = drafts[link.index];
      if (d) claims.set(issueHash(d.title, d.body), key(action.id, d.index));
    }
    if (drafts.length === 1 && drafts[0]!.publication?.status === "confirmed")
      claims.set(issueHash(drafts[0]!.title, drafts[0]!.body), key(action.id, 0));
  }
  const results = store.database.db
    .prepare(`SELECT request_id,step_id,spec_json FROM plan_step
 WHERE space_id=? AND status IN ('unknown','verified')`)
    .all(space);
  for (const row of results) {
    if (except === key(String(row.request_id), Number(row.step_id))) continue;
    const spec = JSON.parse(String(row.spec_json)) as DeliveryStep;
    if (
      spec.capability === "github.issue.create" &&
      spec.target.toLowerCase() === target.toLowerCase()
    )
      claims.set(spec.payloadHash, key(String(row.request_id), Number(row.step_id)));
  }
  return claims;
}
function reviewToken(
  step: DeliveryStep,
  action: Action,
  duplicates: readonly string[],
  matching: string | null,
  problem: IssueSnapshot["problem"],
  saved?: DeliveryReceipt,
) {
  return digest([
    step,
    signature(action),
    duplicates,
    matching,
    problem,
    saved?.status ?? "pending",
    saved?.attemptCount ?? 0,
    saved?.reference ?? null,
  ]);
}

const locks = new WeakMap<OrchestrationStore, Set<string>>();

function issueSteps(
  action: Action,
  account: string | null,
  destination: string | null,
): DeliveryStep[] {
  return readIssueDrafts(action).map((d) => ({
    id: String(d.index),
    capability: "github.issue.create",
    permission: "issues:write",
    target: d.repository.canonical,
    account: account ?? "",
    payloadHash: issueHash(d.title, d.body),
    revision: digest([action.reviewRevision, destination]),
    dependencies: [],
  }));
}

// Persist the request before the user chooses a route. Preparing a draft never
// probes the host's GitHub account or grants permission to publish.
export function prepareIssuePlan(store: OrchestrationStore, action: Action) {
  if (!action.spaceId || !isIssueDraftAction(action)) throw conflict();
  new DeliveryPlan(store, action.spaceId, action.id).save(issueSteps(action, null, null), "review");
}

export function issueProgress(store: OrchestrationStore, action: Action) {
  const verified = issueDeliveryLinks(action);
  const manual = recordedIssueLinks(action).filter(
    (l) => !verified.some((v) => v.index === l.index),
  );
  const drafts = readIssueDrafts(action);
  const publication = drafts[0]?.publication;
  if (drafts.length === 1 && publication?.status === "confirmed" && publication.url)
    manual.push({ index: 0, url: publication.url });
  const plan = action.spaceId ? new DeliveryPlan(store, action.spaceId, action.id) : null;
  const steps = plan?.list() ?? [];
  // A user-provided link can close a draft, but it cannot settle a dispatch.
  // Keep the original receipt visible even when there is no remaining review.
  const uncertain = steps
    .filter((s) => s.status === "unknown")
    .map((s) => ({
      index: Number(s.step.id),
      attempts: s.attemptCount,
      url: s.reference,
      detail: s.detail,
    }));
  const remaining = drafts.flatMap(({ index }) => {
    if (verified.some((v) => v.index === index) || manual.some((v) => v.index === index)) return [];
    const step = steps.find((s) => s.step.id === String(index));
    const status =
      step?.status === "unknown"
        ? "unknown"
        : !pending(action)
          ? "closed"
          : (step?.status ?? "pending");
    return [{ index, status, attempts: step?.attemptCount ?? 0, detail: step?.detail ?? null }];
  });
  return {
    total: drafts.length,
    reviewGroups:
      plan
        ?.reviewGroups(
          steps.filter((s) =>
            remaining.some((r) => r.status === "review" && String(r.index) === s.step.id),
          ),
        )
        .map((group) => group.map((s) => Number(s.step.id))) ?? [],
    verified,
    manual,
    uncertain,
    remaining,
    guidance:
      "Verify uncertain results before retrying. Manual links do not establish authorship or content. Closed drafts say nothing about remote results.",
  };
}

// A known GitHub reference belongs to one draft even before readback succeeds.
// Check both directions, including other bundles in this Space.
export function conflictsWithIssueReference(
  store: OrchestrationStore,
  space: SpaceId,
  actionId: ActionId,
  index: number,
  url: string,
) {
  const rows = store.database.db
    .prepare(`SELECT request_id,step_id,reference FROM plan_step
      WHERE space_id=? AND status='unknown' AND reference IS NOT NULL
        AND json_extract(spec_json,'$.capability')='github.issue.create'
        AND ((request_id=? AND step_id=?) OR reference=? COLLATE NOCASE)`)
    .all(space, actionId, String(index), url);
  return rows.some(
    (row) =>
      row.request_id !== actionId ||
      row.step_id !== String(index) ||
      String(row.reference).toLowerCase() !== url.toLowerCase(),
  );
}

function matchFor(snapshot: IssueSnapshot, title: string, body: string) {
  const hash = issueHash(title, body);
  const same = snapshot.issues.filter(
    (i) => i.author === snapshot.account && issueHash(i.title, i.body) === hash,
  );
  return same.length === 1 ? same[0]!.url : null;
}

export async function reviewIssues(
  store: OrchestrationStore,
  github: GitHubIssues,
  dispatcher: WakeDispatcher,
  actor: string,
  payload: Record<string, unknown>,
  submit: boolean,
): Promise<IssueReview> {
  const primary = store.actions.getAction(payload.actionId as ActionId);
  if (
    !primary?.spaceId ||
    !pending(primary) ||
    store.getSpace(primary.spaceId)?.status !== "active"
  )
    throw conflict();
  const space = primary.spaceId;
  const repo = readIssueDrafts(primary)[0]?.repository;
  if (!repo) throw conflict();
  const locale: ActionLocale =
    primary.conversationLocale ?? (payload.locale === "fr" ? "fr" : "en");
  const actions = [
    primary,
    ...(payload.related === true
      ? store.actions
          .listActions({ spaceId: space })
          .filter(
            (a) =>
              a.id !== primary.id &&
              pending(a) &&
              a.sourceRef?.toLowerCase() === repo.canonical.toLowerCase() &&
              readIssueDrafts(a).length > 0,
          )
      : []),
  ];
  const selection = submit ? decodeSelection(payload.selection) : [];
  const selected = new Map(selection.map((s) => [key(s.actionId, s.index), s]));
  if (
    submit &&
    (!selection.length ||
      selected.size !== selection.length ||
      selection.some(
        (s) => !actions.some((a) => a.id === s.actionId && readIssueDrafts(a)[s.index]),
      ))
  )
    throw conflict();
  const busy = locks.get(store) ?? new Set<string>();
  const group = space + "/" + repo.canonical.toLowerCase();
  if (submit && busy.has(group)) throw conflict();
  if (submit) {
    busy.add(group);
    locks.set(store, busy);
  }
  const wakeReason =
    "GitHub review updated. Check issueProgress for each selected Action (" +
    [...new Set(selection.map((s) => s.actionId))].join(", ") +
    ") for verified deliveries, manual links and outstanding items. Do not repeat uncertain submissions.";
  let wakeReceipt: string | undefined;
  try {
    const snapshot = await github.inspect(repo);
    const target = repo.canonical;
    const account = snapshot.account;
    const writable =
      !!account &&
      !!snapshot.destination &&
      (!snapshot.problem || snapshot.problem === "incomplete");
    const items: Array<IssueReview["items"][number]> = [];
    const claims = relatedClaims(store, space, target);
    const attempted = new Set<string>();
    const stillCurrent = (action: Action) => {
      const current = store.actions.getAction(action.id);
      return (
        current &&
        pending(current) &&
        signature(current) === signature(action) &&
        store.getSpace(space)?.status === "active"
      );
    };
    if (!stillCurrent(primary)) throw conflict();
    for (const action of actions) {
      if (!stillCurrent(action)) continue;
      const drafts = readIssueDrafts(action);
      const plan = new DeliveryPlan(store, space, action.id);
      const prior = plan.list();
      const steps = issueSteps(action, account, snapshot.destination);
      const verified = issueDeliveryLinks(action);
      const recorded = recordedIssueLinks(action);
      const available = (index: number) => {
        if (!stillCurrent(action)) return false;
        const latest = store.actions.getAction(action.id)!;
        return !recordedIssueLinks(latest).some((i) => i.index === index);
      };
      const approved = new Set<string>();
      const publish = new Set<string>();
      const match = new Set<string>();
      const refs = new Map<string, string>();
      const first = items.length;
      for (const draft of drafts) {
        const { index, title, body } = draft;
        const id = String(index);
        const step = steps[index]!;
        const saved = prior.find((r) => r.step.id === id);
        const existing = recorded.find((i) => i.index === index);
        const duplicates = snapshot.issues
          .filter(
            (i) =>
              i.title.trim().toLowerCase() === title.trim().toLowerCase() ||
              i.body.trim() === body.trim(),
          )
          .map((i) => i.url)
          .sort();
        const matching = matchFor(snapshot, title, body);
        const duplicate =
          !matching && snapshot.issues.some((i) => issueHash(i.title, i.body) === step.payloadHash);
        const owner = claims.get(step.payloadHash);
        const overlap = owner && owner !== key(action.id, index);
        const approval = reviewToken(step, action, duplicates, matching, snapshot.problem, saved);
        const choice = selected.get(key(action.id, index));
        const valid =
          choice &&
          choice.approval === approval &&
          writable &&
          (!saved ||
            saved.status !== "unknown" ||
            (saved.step.account === account && saved.step.revision === step.revision));
        const item = {
          actionId: action.id,
          index,
          title,
          body,
          approval,
          duplicates,
          match: matching,
          url: existing?.url ?? saved?.reference ?? null,
          status: existing
            ? verified.some((v) => v.index === index)
              ? ("verified" as const)
              : ("recorded" as const)
            : overlap || (duplicate && !saved?.reference)
              ? ("blocked" as const)
              : (saved?.status ?? ("pending" as const)),
          detail: existing
            ? null
            : overlap
              ? "overlap"
              : duplicate && !saved?.reference
                ? "duplicate"
                : (saved?.detail ?? null),
        };
        items.push(item);
        if (!choice || existing || overlap || (duplicate && !saved?.reference)) continue;
        if (attempted.has(step.payloadHash)) {
          items[items.length - 1] = { ...item, status: "blocked", detail: "overlap" };
          continue;
        }
        if (
          !valid ||
          (choice.operation === "publish" &&
            (choice.url || matching || saved?.status === "unknown" || store.automationPause))
        ) {
          items[items.length - 1] = { ...item, status: "changed", detail: "changed" };
          continue;
        }
        attempted.add(step.payloadHash);
        if (choice.operation === "match") {
          const url = choice.url ?? matching ?? saved?.reference;
          if (url) {
            const link = parsePublicGitHubIssueUrl(url, repo);
            if (!link) throw conflict();
            refs.set(id, link.url);
          }
          match.add(id);
        } else publish.add(id);
      }
      if (!match.size && !publish.size) continue;
      // Preserve the original account of an outstanding write. Selecting one sibling
      // never revises another sibling's authorization or its uncertain receipt.
      const rows = plan.save(
        steps.map((step) => {
          const saved = prior.find((r) => r.step.id === step.id);
          return saved &&
            ((!publish.has(step.id) && !match.has(step.id)) ||
              saved.status === "verified" ||
              saved.status === "unknown")
            ? saved.step
            : step;
        }),
      );
      for (const row of rows) if (publish.has(row.step.id)) approved.add(row.digest);
      plan.register({
        route: "github-cli",
        capability: "github.issue.create",
        ready: async (step) => writable && step.account === account && available(Number(step.id)),
        async execute(step) {
          const draft = drafts[Number(step.id)]!;
          return github.post(
            repo,
            snapshot,
            draft,
            () =>
              available(Number(step.id)) &&
              !store.automationPause &&
              !relatedClaims(store, space, target, key(action.id, Number(step.id))).has(
                step.payloadHash,
              ),
          );
        },
        async verify(step, reference) {
          const draft = drafts[Number(step.id)]!;
          const url = reference ?? matchFor(await github.inspect(repo), draft.title, draft.body);
          if (!url || !parsePublicGitHubIssueUrl(url, repo)) return null;
          const issue = await github.read(repo, url, snapshot);
          if (
            !issue ||
            issue.url !== url ||
            !available(Number(step.id)) ||
            conflictsWithIssueReference(store, space, action.id, Number(step.id), url) ||
            claimed(store, space, url, action.id)
          )
            return null;
          return {
            reference: issue.url,
            account: issue.author,
            target: step.target,
            payloadHash: issueHash(issue.title, issue.body),
          };
        },
      });
      for (const [ids, reconcileOnly] of [
        [match, true],
        [publish, false],
      ] as const) {
        if (!ids.size) continue;
        await plan.run({
          actor,
          authorize: () => (stillCurrent(action) ? "ask" : "refuse"),
          approved,
          selected: ids,
          retry: true,
          reconcileOnly,
          references: refs,
          onVerified: (receipt) => {
            if (!stillCurrent(action) || !receipt.reference) throw conflict();
            const current = store.actions.getAction(action.id)!;
            const resolved = recordDelivery(
              store,
              current,
              Number(receipt.step.id),
              receipt.reference,
              action.conversationLocale ?? locale,
              reconcileOnly,
            );
            // Journal one wake in the first completed Action's receipt transaction.
            // Subsequent items can fail or be interrupted independently.
            if (resolved) wakeReceipt ??= store.queueWake(space, wakeReason, []);
          },
        });
      }
      for (const row of plan.list()) {
        const n = Number(row.step.id);
        if (!match.has(row.step.id) && !publish.has(row.step.id)) continue;
        const current = items[first + n]!;
        items[first + n] = {
          ...current,
          approval: reviewToken(
            steps[n]!,
            action,
            current.duplicates,
            current.match,
            snapshot.problem,
            row,
          ),
          status: row.status,
          detail: match.has(row.step.id) && row.status !== "verified" ? "unmatched" : row.detail,
          url: row.reference,
        };
      }
    }
    return {
      repository: target,
      account,
      problem: store.automationPause ? "paused" : snapshot.problem,
      items,
    };
  } finally {
    if (submit) busy.delete(group);
    if (
      wakeReceipt &&
      store.database.db.prepare("SELECT 1 FROM pending_wake WHERE id=?").get(wakeReceipt)
    )
      dispatcher.enqueueWake({ spaceId: space, reason: wakeReason, receipt: wakeReceipt });
  }
}

function claimed(store: OrchestrationStore, space: SpaceId, url: string, id: ActionId) {
  return store.actions
    .listActions({ spaceId: space })
    .some(
      (a) =>
        (a.id !== id && a.resolution?.note?.toLowerCase() === url.toLowerCase()) ||
        recordedIssueLinks(a).some((i) => i.url.toLowerCase() === url.toLowerCase()),
    );
}

function recordDelivery(
  store: OrchestrationStore,
  action: Action,
  index: number,
  url: string,
  locale: ActionLocale,
  external: boolean,
) {
  const fr = locale === "fr";
  const links = recordedIssueLinks(action);
  const total = readIssueDrafts(action).length;
  if (links.some((l) => l.index === index || l.url.toLowerCase() === url.toLowerCase()))
    throw conflict();
  const manual = links.length - issueDeliveryLinks(action).length;
  const done = links.length + 1 === total;
  const title = fr ? "Publication vérifiée sur GitHub" : "Verified GitHub publication";
  const detail = fr
    ? "Compte, dépôt, titre et texte vérifiés."
    : "Account, repository, title and body verified.";
  const evidence: Action["evidence"] = [
    ...action.evidence,
    {
      kind: "checks",
      title,
      rows: [
        {
          status: "ok",
          name: (fr ? "Ticket " : "Issue ") + String(index + 1),
          url,
          detail,
          source: "issue_delivery:" + String(index),
        },
      ],
      provenance: { source: "orchestrator", readAt: nowIso() },
    },
  ];
  const updated: Action = done
    ? {
        ...action,
        evidence,
        status: "resolved",
        resolvedBy: external ? "external" : "echo",
        resolvedAt: nowIso(),
        snoozedUntil: null,
        resolution: {
          locale,
          note: total === 1 ? url : [...links.map((l) => l.url), url].join("\n"),
          rationale: manual
            ? fr
              ? `${total - manual} vérifiés sur GitHub, ${manual} liens indiqués manuellement. Le contenu de ces liens reste à vérifier.`
              : `${total - manual} verified on GitHub, ${manual} links recorded manually. Manual link content remains unverified.`
            : detail,
        },
      }
    : { ...action, evidence };
  store.actions.updateAction(
    "system:verified_delivery",
    updated,
    done ? "action.resolved" : "action.updated",
  );
  return done;
}
