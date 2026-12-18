import { redactCredentials } from "../redaction.ts";
import { readWorkerOperation } from "./WorkerOperations.ts";
import {
  canPublishActionStep,
  isManualSetupAction,
  isPrivateOrNativeAction,
  publicActionResolution,
  readIssuePublicationReceipt,
  isIssueDraftAction,
  widgetDisplayTitle,
  type Action,
  type ActionId,
  type McpContextSection,
  type SpaceId,
  type EvidenceBlock,
} from "@echo/contracts";
import { wrapUntrustedWorkerOutput } from "../engine/WakePacket.ts";
import { issueProgress } from "../engine/IssueDelivery.ts";
import { assistanceTiming } from "../engine/ActionProposals.ts";
import {
  MAX_MCP_RESULT_BYTES,
  enforceMcpByteBudget,
  jsonUtf8ByteLength,
  sliceUtf16Safe,
  truncateChars,
} from "./mcpResponseBudget.ts";
import {
  requireNonEmptyString,
  requireInteger,
  redactCredentialsForJson,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";
import { TOOL_INPUT_SCHEMAS } from "./toolCatalog.ts";

const VALID_CONTEXT_SECTIONS: ReadonlySet<McpContextSection> = new Set([
  "spaces",
  "policy",
  "rules",
  "goals",
  "checks",
  "openActions",
  "recentlyHandledActions",
  "managedThreads",
  "remainingBudgets",
  "members",
  "environments",
  "widgets",
  "boards",
]);

// Never pass a private form through a regex-only redactor. PINs, opaque
// passwords and legacy answers with superseded field IDs can be plain text.
// Keep IDs for coordination and public siblings for mixed forms.
function actionForContext(action: Action): Action {
  const manual = isManualSetupAction(action);
  const restricted = manual || isPrivateOrNativeAction(action);
  return {
    ...action,
    resolution: publicActionResolution(action),
    ...(restricted
      ? {
          ask: manual ? "Waiting for a private setup step" : "Continue in the worker thread",
          summary: "",
          options: [],
          recommendation: null,
          evidence: [],
          undo: null,
          steps: action.steps.map((step) =>
            !manual && canPublishActionStep(step)
              ? step
              : {
                  id: step.id,
                  kind: step.kind,
                  heading: "Private step",
                  question: "Complete this step in the worker thread.",
                },
          ),
        }
      : {}),
  };
}

function formatEvidenceBlockForMcp(
  action: Action,
  index: number,
  block: EvidenceBlock,
  textOffset: number,
  maxChars: number,
): Record<string, unknown> {
  const isUntrustedWorkerData = block.provenance.source !== "orchestrator";
  const wrapIfWorker = (label: string, text: string) =>
    isUntrustedWorkerData ? wrapUntrustedWorkerOutput(label, text) : text;

  switch (block.kind) {
    case "change": {
      const sliced = sliceUtf16Safe(block.patch, textOffset, maxChars);
      return {
        index,
        kind: block.kind,
        repository: block.repository,
        fromBranch: block.fromBranch,
        toBranch: block.toBranch,
        ...(block.pullRequestNumber === undefined
          ? {}
          : { pullRequestNumber: block.pullRequestNumber }),
        ...(block.pullRequestUrl === undefined ? {} : { pullRequestUrl: block.pullRequestUrl }),
        additions: block.additions,
        deletions: block.deletions,
        files: block.files.slice(0, 40),
        ...(block.files.length > 40 ? { filesTotal: block.files.length } : {}),
        patch: wrapIfWorker(`action:${action.id}:change:${index}`, sliced.slice),
        patchTotalChars: block.patch.length,
        textOffset: sliced.startOffset,
        nextTextOffset: sliced.nextOffset,
        truncated: block.truncated || sliced.nextOffset !== null,
        provenance: block.provenance,
      };
    }
    case "excerpt": {
      const sliced = sliceUtf16Safe(block.markdown, textOffset, maxChars);
      return {
        index,
        kind: block.kind,
        title: block.title,
        markdown: wrapIfWorker(`action:${action.id}:excerpt:${index}`, sliced.slice),
        totalChars: block.markdown.length,
        textOffset: sliced.startOffset,
        nextTextOffset: sliced.nextOffset,
        provenance: block.provenance,
      };
    }
    case "command": {
      const rawOutput = block.output ?? "";
      const slicedOutput = rawOutput ? sliceUtf16Safe(rawOutput, textOffset, maxChars) : null;
      return {
        index,
        kind: block.kind,
        where: block.where,
        command: wrapIfWorker(
          `action:${action.id}:command:${index}`,
          truncateChars(block.command, 1_000),
        ),
        ...(slicedOutput
          ? {
              output: wrapIfWorker(
                `action:${action.id}:command_output:${index}`,
                slicedOutput.slice,
              ),
              outputTotalChars: rawOutput.length,
              textOffset: slicedOutput.startOffset,
              nextTextOffset: slicedOutput.nextOffset,
            }
          : {}),
        ...(block.exitCode === undefined ? {} : { exitCode: block.exitCode }),
        ...(block.note === undefined ? {} : { note: truncateChars(block.note, 500) }),
        provenance: block.provenance,
      };
    }
    case "checks":
      return {
        index,
        kind: block.kind,
        title: block.title,
        rows: block.rows.slice(0, 30).map((row) => ({
          ...row,
          detail: wrapIfWorker(
            `action:${action.id}:check:${index}`,
            truncateChars(row.detail, 300),
          ),
        })),
        ...(block.rows.length > 30 ? { rowsTotal: block.rows.length } : {}),
        provenance: block.provenance,
      };
    case "note": {
      const sliced = sliceUtf16Safe(block.body, textOffset, maxChars);
      return {
        index,
        kind: block.kind,
        tone: block.tone,
        title: block.title,
        body: sliced.slice,
        totalChars: block.body.length,
        textOffset: sliced.startOffset,
        nextTextOffset: sliced.nextOffset,
        provenance: block.provenance,
      };
    }
    case "compare":
      return {
        index,
        kind: block.kind,
        title: block.title,
        columns: block.columns,
        rows: block.rows.slice(0, 25),
        ...(block.rows.length > 25 ? { rowsTotal: block.rows.length } : {}),
        ...(block.note === undefined ? {} : { note: truncateChars(block.note, 500) }),
        provenance: block.provenance,
      };
    case "plan":
      return {
        index,
        kind: block.kind,
        title: block.title,
        threads: block.threads.slice(0, 25),
        ...(block.threads.length > 25 ? { threadsTotal: block.threads.length } : {}),
        provenance: block.provenance,
      };
  }
}

export function createContextTools({
  store,
  mirror,
  budgets,
  dispatcher,
}: Pick<ToolServices, "store" | "mirror" | "budgets" | "dispatcher">) {
  function actionText(action: Action, value: string) {
    return action.threadId
      ? wrapUntrustedWorkerOutput("worker action", value)
      : redactCredentials(value);
  }

  return {
    echo_get_context({ binding, args }) {
      // A misspelled scope filter must never expand a targeted request to all of Root.
      for (const key of Object.keys(args)) {
        if (!Object.hasOwn(TOOL_INPUT_SCHEMAS.echo_get_context.properties, key)) {
          throw new Error(`Unknown context filter "${key}". Use spaceId to select a Space.`);
        }
      }
      if (binding.scope === "widget") {
        const widgetSlug = binding.widgetSlug ?? null;
        const widget = widgetSlug ? store.boards.getWidgetBySlug(widgetSlug) : null;
        const builderSpace = widget && store.boards.getBuilderSpace(widget.id);
        const allBoards = store.boards.listBoards(builderSpace ?? undefined).map((b) => ({
          id: b.id,
          slug: b.slug,
          title: b.title,
          spaceId: b.spaceId,
        }));
        const widgetPayload = {
          scope: "widget" as const,
          widgetSlug,
          widget: widget
            ? {
                id: widget.id,
                slug: widget.slug,
                title: widgetDisplayTitle(widget),
                status: widget.status,
                manifest: widget.manifest,
                gitCommitSha: widget.gitCommitSha,
                builderThreadId: widget.builderThreadId ?? null,
                pendingBoardId: widget.pendingBoardId ?? null,
                buildPrompt: widget.buildPrompt ? truncateChars(widget.buildPrompt, 1_000) : null,
                updatedAt: widget.updatedAt,
              }
            : null,
          boards: allBoards.slice(0, 20),
          ...(allBoards.length > 20 ? { boardsTotal: allBoards.length } : {}),
        };
        return enforceMcpByteBudget(widgetPayload, MAX_MCP_RESULT_BYTES).value;
      }

      // Parse optional section filter
      let requestedSections: ReadonlySet<McpContextSection> | null = null;
      if (args.sections !== undefined) {
        if (!Array.isArray(args.sections)) {
          throw new Error('Invalid argument "sections" (expected array of section names).');
        }
        const next = new Set<McpContextSection>();
        for (const raw of args.sections) {
          if (typeof raw !== "string" || !VALID_CONTEXT_SECTIONS.has(raw as McpContextSection)) {
            throw new Error(
              `Invalid section "${String(raw)}" (expected one of: ${[...VALID_CONTEXT_SECTIONS].join(", ")}).`,
            );
          }
          next.add(raw as McpContextSection);
        }
        requestedSections = next;
      }
      const wants = (section: McpContextSection) =>
        requestedSections === null || requestedSections.has(section);

      // Optional spaceId filter (Root can narrow to one space; Space can only read its own data)
      let filterSpaceId: SpaceId | null = binding.spaceId;
      if (args.spaceId !== undefined) {
        const requestedSpaceId = requireNonEmptyString(args, "spaceId") as SpaceId;
        if (binding.spaceId !== null && requestedSpaceId !== binding.spaceId) {
          throw new Error(
            `Scope violation: Cannot read context for space "${requestedSpaceId}" from space scope "${binding.spaceId}".`,
          );
        }
        filterSpaceId = requestedSpaceId;
      }

      const clampInt = (raw: unknown, fallback: number, min: number, max: number): number =>
        typeof raw === "number" && Number.isFinite(raw)
          ? Math.min(max, Math.max(min, Math.floor(raw)))
          : fallback;

      const includeCompletedChecks = args.includeCompletedChecks === true;
      const includeAchievedGoals = args.includeAchievedGoals === true;
      const openActionsLimit = clampInt(args.openActionsLimit, 15, 0, 50);
      const recentlyHandledLimit = clampInt(args.recentlyHandledLimit, 5, 0, 25);
      const checksLimit = clampInt(args.checksLimit, 30, 0, 100);
      const managedThreadsLimit = clampInt(args.managedThreadsLimit, 15, 0, 50);

      const scopeId = filterSpaceId;
      const selectedSpace = scopeId ? store.getSpace(scopeId) : null;
      const scopedSpaces = scopeId ? (selectedSpace ? [selectedSpace] : []) : store.listSpaces();
      const scopedSpaceIds = new Set(scopedSpaces.map((p) => p.id));
      const policy = scopeId ? store.getPolicy(scopeId) : null;
      const enabledRules =
        scopeId && wants("rules")
          ? store
              .listRulesForSpace(scopeId)
              .filter((r) => r.enabled)
              .map((r) => ({
                id: r.id,
                text: truncateChars(r.text, 200),
                sourceActionId: r.sourceActionId,
              }))
          : [];

      const allScopedGoals = store.goals.listGoals(scopeId);
      const scopedChecks = store.goals.listChecks(scopeId);
      const filteredGoals = allScopedGoals.filter(
        (g) => includeAchievedGoals || g.status !== "achieved",
      );
      const nonRemovedChecksByGoal = Map.groupBy(
        scopedChecks.filter((c) => c.status !== "removed"),
        (c) => c.goalId,
      );
      const projectedGoals = filteredGoals.map((g) => {
        const gChecks = nonRemovedChecksByGoal.get(g.id) ?? [];
        return {
          id: g.id,
          spaceId: g.spaceId,
          title: truncateChars(g.title, 180),
          status: g.status,
          closeMode: g.closeMode,
          loopEnabled: g.loopEnabled,
          loopSchedule: g.loopSchedule,
          dueAt: g.dueAt,
          achievedAt: g.achievedAt,
          activeChecksCount: gChecks.filter((c) => c.status === "active").length,
          metChecksCount: gChecks.filter((c) => c.status === "active" && c.met).length,
          proposedChecksCount: gChecks.filter((c) => c.status === "proposed").length,
          heldOpenChecksCount: gChecks.filter((c) => c.status === "active" && c.heldOpen).length,
        };
      });

      const scopedGoalIds = new Set(filteredGoals.map((g) => g.id));
      const allEligibleChecks = scopedChecks.filter((c) => {
        if (c.status === "removed") return false;
        if (!scopedGoalIds.has(c.goalId)) return false;
        if (!includeCompletedChecks && c.met && !c.heldOpen) return false;
        return true;
      });
      const projectedChecks = allEligibleChecks.slice(0, checksLimit).map((c) => ({
        id: c.id,
        goalId: c.goalId,
        text: truncateChars(c.text, 200),
        status: c.status,
        decider: c.decider,
        verifierKind: c.verifierKind,
        met: c.met,
        heldOpen: c.heldOpen,
        proofKind: c.proofKind,
        ...(c.proofText ? { proofText: truncateChars(c.proofText, 160) } : {}),
        lastVerifiedAt: c.lastVerifiedAt,
        ...(c.verifierKind === "command"
          ? {
              approvalRequired: !c.verifierApprovalDigest,
              lastExitCode: c.lastCommandResult?.exitCode ?? null,
              executionFailed: Boolean(c.lastCommandResult?.error),
            }
          : {}),
      }));

      const open = store.actions.contextPage(
        scopeId,
        "open",
        wants("openActions") ? openActionsLimit : 0,
      );
      const projectedOpenActions = open.actions.map(actionForContext).map((a) => ({
        id: a.id,
        spaceId: a.spaceId,
        checkId: a.checkId,
        environmentId: a.environmentId,
        threadId: a.threadId,
        kind: a.kind,
        status: a.status,
        rank: a.rank,
        ask: actionText(a, truncateChars(redactCredentials(a.ask), 200)),
        summary: actionText(a, truncateChars(redactCredentials(a.summary), 240)),
        options: a.options.slice(0, 6).map((opt) => ({
          id: opt.id,
          label: actionText(a, truncateChars(redactCredentials(opt.label), 80)),
          ...(opt.recommended ? { recommended: true } : {}),
        })),
        recommendation: a.recommendation
          ? {
              ...(a.recommendation.optionId === undefined
                ? {}
                : { optionId: a.recommendation.optionId }),
              rationale: truncateChars(redactCredentials(a.recommendation.rationale), 160),
            }
          : null,
        evidenceCount: a.evidence.length,
        evidenceKinds: a.evidence.map((ev) => ev.kind),
        hasEffect: a.effect !== null,
        createdAt: a.createdAt,
        ...assistanceTiming(a),
        snoozedUntil: a.snoozedUntil,
      }));

      // Show recent resolutions first, independent of inbox rank.
      const recent = store.actions.contextPage(
        scopeId,
        "recent",
        wants("recentlyHandledActions") ? recentlyHandledLimit : 0,
      );
      const projectedRecentlyHandled = recent.actions.map(actionForContext).map((a) => ({
        id: a.id,
        spaceId: a.spaceId,
        kind: a.kind,
        ask: actionText(a, truncateChars(redactCredentials(a.ask), 160)),
        status: a.status,
        resolvedBy: a.resolvedBy,
        resolutionOptionId: a.resolution?.optionId ?? null,
        ...(a.resolution?.stopItems?.length ? { hasReportStopHistory: true } : {}),
        resolutionNote: a.resolution?.note
          ? truncateChars(redactCredentials(a.resolution.note), 120)
          : null,
        resolvedAt: a.resolvedAt,
      }));

      const allManagedThreads = store.listManagedThreads(scopeId);
      const projectedManagedThreads = allManagedThreads.slice(0, managedThreadsLimit).map((t) => {
        const shell = mirror?.getThreadShell(t.environmentId, t.threadId);
        return {
          status: shell?.hasPendingWork ? "working" : (shell?.status ?? "unknown"),
          latestRunId: shell?.latestRunId ?? null,
          updatedAt: shell?.updatedAt ?? null,
          settled: shell?.settled ?? false,
          environmentId: t.environmentId,
          threadId: t.threadId,
          spaceId: t.spaceId,
          ...(t.managed && shell?.group ? { grouped: true } : {}),
          launchedByEcho: t.launchedByEcho,
          managed: t.managed,
          purpose: t.purpose,
          autoFollowUps: t.autoFollowUps,
          reviewRound: t.reviewRound,
        };
      });

      const remainingBudgets = !wants("remainingBudgets")
        ? null
        : budgets && scopeId && policy
          ? budgets.getRemainingBudgets(scopeId, policy)
          : budgets && scopeId === null
            ? {
                root: budgets.getRemainingBudgets(null, { budgets: store.getRootBudgets() }),
                ...Object.fromEntries(
                  store
                    .listPolicies()
                    .filter((p) => scopedSpaceIds.has(p.spaceId))
                    .map((p) => [p.spaceId, budgets!.getRemainingBudgets(p.spaceId, p)]),
                ),
              }
            : null;

      const allWidgets = store.boards
        .listWidgets()
        .filter((w) => w.kind === "custom")
        .map((w) => ({
          id: w.id,
          slug: w.slug,
          title: widgetDisplayTitle(w),
          status: w.status,
          updatedAt: w.updatedAt,
        }));
      const allBoards = store.boards.listBoards(scopeId ?? undefined).map((b) => ({
        id: b.id,
        slug: b.slug,
        title: b.title,
        spaceId: b.spaceId,
      }));
      const allMembers = wants("members") ? store.listSpaceProjects(scopeId) : [];
      // Security hygiene: never expose internal `sessionSecretRef` or auth `scopes` in MCP context
      const safeEnvironments = (wants("environments") ? store.snapshotEnvironments() : [])
        .filter((e) => e.status !== "removed" && e.status !== "revocation_pending")
        .map((e) => ({
          environmentId: e.environmentId,
          name: e.name,
          role: e.role,
          status: e.status,
          t3Version: e.t3Version,
          versionWarning: e.versionWarning,
          lastSeenAt: e.lastSeenAt,
        }));

      const omitted: Array<string> = [];
      if (allEligibleChecks.length > projectedChecks.length) {
        omitted.push(`checks (${projectedChecks.length}/${allEligibleChecks.length})`);
      }
      if (open.total > openActionsLimit) {
        omitted.push(`openActions (${openActionsLimit}/${open.total})`);
      }
      if (recent.total > recentlyHandledLimit) {
        omitted.push(`recentlyHandledActions (${recentlyHandledLimit}/${recent.total})`);
      }
      if (allManagedThreads.length > projectedManagedThreads.length) {
        omitted.push(
          `managedThreads (${projectedManagedThreads.length}/${allManagedThreads.length})`,
        );
      }
      if (allWidgets.length > 20) {
        omitted.push(`widgets (20/${allWidgets.length})`);
      }
      if (allBoards.length > 20) {
        omitted.push(`boards (20/${allBoards.length})`);
      }

      const leanSpaces = scopedSpaces.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        status: p.status,
        orchestratorThreadId: p.orchestratorThreadId,
      }));

      const payload: Record<string, unknown> = {
        scope: binding.scope,
        ...(scopeId !== null
          ? { space: leanSpaces.find((p) => p.id === scopeId) ?? null }
          : wants("spaces")
            ? { spaces: leanSpaces }
            : {}),
        ...(wants("policy") ? { policy } : {}),
        ...(wants("rules") ? { rules: enabledRules } : {}),
        ...(wants("goals") ? { goals: projectedGoals } : {}),
        ...(wants("checks") ? { checks: projectedChecks } : {}),
        ...(wants("openActions") ? { openActions: projectedOpenActions } : {}),
        ...(wants("recentlyHandledActions")
          ? { recentlyHandledActions: projectedRecentlyHandled }
          : {}),
        ...(wants("managedThreads") ? { managedThreads: projectedManagedThreads } : {}),
        ...(wants("remainingBudgets") ? { remainingBudgets } : {}),
        ...(wants("members")
          ? {
              members: allMembers,
              ...(binding.scope === "space" && {
                memberInventory: {
                  total: allMembers.length,
                  tool: "echo_list_projects",
                  pagination: "nextCursor",
                },
              }),
            }
          : {}),
        ...(wants("environments") ? { environments: safeEnvironments } : {}),
        ...(wants("widgets") ? { widgets: allWidgets.slice(0, 20) } : {}),
        ...(wants("boards") ? { boards: allBoards.slice(0, 20) } : {}),
        counts: {
          spaces: scopedSpaces.length,
          goals: allScopedGoals.length,
          activeGoals: allScopedGoals.filter((g) => g.status === "active").length,
          checks: allEligibleChecks.length,
          openActions: open.total,
          recentlyHandledActions: recent.total,
          managedThreads: allManagedThreads.length,
          widgets: allWidgets.length,
          boards: allBoards.length,
        },
        ...(omitted.length > 0
          ? {
              omitted,
              hint: "Use echo_get_context({ spaceId, sections, includeCompletedChecks }) for targeted reads, or echo_read_action({ actionId }) for full Action evidence and diffs.",
            }
          : {}),
      };

      const noteOmitted = (entry: string) => {
        if (!omitted.includes(entry)) omitted.push(entry);
        payload.omitted = [...omitted];
        payload.hint =
          "Payload trimmed to fit the 20 KB inline MCP budget. Narrow with echo_get_context({ spaceId, sections }) or drill into Actions via echo_read_action({ actionId }).";
      };

      const trimArrayField = (key: string, maxItems: number, label: string) => {
        const current = payload[key];
        if (Array.isArray(current) && current.length > maxItems) {
          payload[key] = current.slice(0, maxItems);
          noteOmitted(`${label} (budget-trimmed to ${maxItems})`);
        }
      };

      const shrinkSteps: Array<() => void> = [
        () => trimArrayField("recentlyHandledActions", 0, "recentlyHandledActions"),
        () => {
          trimArrayField("widgets", 5, "widgets");
          trimArrayField("boards", 5, "boards");
        },
        () => {
          trimArrayField("widgets", 0, "widgets");
          trimArrayField("boards", 0, "boards");
          trimArrayField("managedThreads", 5, "managedThreads");
        },
        () => {
          trimArrayField("managedThreads", 0, "managedThreads");
          trimArrayField("checks", 15, "checks");
        },
        () => {
          trimArrayField("checks", 5, "checks");
          trimArrayField("openActions", 8, "openActions");
        },
        () => {
          trimArrayField("checks", 0, "checks");
          trimArrayField("openActions", 4, "openActions");
          if (Array.isArray(payload.openActions)) {
            payload.openActions = (payload.openActions as Array<Record<string, unknown>>).map(
              (a) => ({
                ...a,
                summary: typeof a.summary === "string" ? truncateChars(a.summary, 100) : a.summary,
              }),
            );
          }
        },
        () => {
          trimArrayField("members", 15, "members");
          trimArrayField("goals", 15, "goals");
        },
        () => {
          trimArrayField("members", 0, "members");
          trimArrayField("goals", 8, "goals");
          trimArrayField("spaces", 20, "spaces");
          if ("remainingBudgets" in payload && scopeId === null) {
            delete payload.remainingBudgets;
            noteOmitted("remainingBudgets (budget-trimmed)");
          }
        },
        () => {
          trimArrayField("goals", 3, "goals");
          trimArrayField("openActions", 2, "openActions");
          trimArrayField("spaces", 10, "spaces");
        },
      ];

      return enforceMcpByteBudget(payload, MAX_MCP_RESULT_BYTES, shrinkSteps).value;
    },

    echo_read_action({ binding, args }) {
      const actionId = requireNonEmptyString(args, "actionId") as ActionId;
      const record = store.actions.getAction(actionId);
      if (!record) {
        if (binding.spaceId !== null) {
          throw new Error(
            `Scope violation: Action "${actionId}" is outside space scope "${binding.spaceId}".`,
          );
        }
        throw new Error(`Action not found: "${actionId}".`);
      }
      if (binding.spaceId !== null && record.spaceId !== binding.spaceId) {
        throw new Error(
          `Scope violation: Action "${actionId}" is outside space scope "${binding.spaceId}".`,
        );
      }

      const action = actionForContext(record);
      const operation =
        action.source === "orchestrator" &&
        action.spaceId &&
        action.sourceRef &&
        action.dedupeKey.startsWith("effect:operation:")
          ? readWorkerOperation(store, action.spaceId, action.sourceRef)?.summary
          : null;
      const history = action.resolution?.stopItems?.length
        ? dispatcher.inbox.reportStopHistory(action)
        : null;
      const issuePublication = readIssuePublicationReceipt(action);
      const resolution = history
        ? {
            ...action.resolution,
            stopItems: history.stopItems.length ? history.stopItems : undefined,
          }
        : action.resolution;
      const includeEvidence = args.includeEvidence !== false;
      const evidenceIndex =
        args.evidenceIndex === undefined ? null : requireInteger(args, "evidenceIndex");
      const textOffset =
        typeof args.textOffset === "number" && Number.isFinite(args.textOffset)
          ? Math.max(0, Math.floor(args.textOffset))
          : 0;
      const maxChars =
        typeof args.maxChars === "number" && Number.isFinite(args.maxChars)
          ? Math.min(16_000, Math.max(500, Math.floor(args.maxChars)))
          : 8_000;

      if (
        evidenceIndex !== null &&
        (evidenceIndex < 0 || evidenceIndex >= action.evidence.length)
      ) {
        throw new Error(
          `Invalid evidenceIndex ${evidenceIndex} for Action "${actionId}" (has ${action.evidence.length} evidence block(s)).`,
        );
      }

      const expiredAssistance =
        action.status === "expired" &&
        action.effect?.kind === "launch_thread" &&
        action.effect.supervisedAssistance;
      const buildResponse = (charBudget: number) => {
        const formattedEvidence = includeEvidence
          ? evidenceIndex !== null
            ? [
                formatEvidenceBlockForMcp(
                  action,
                  evidenceIndex,
                  action.evidence[evidenceIndex]!,
                  textOffset,
                  charBudget,
                ),
              ]
            : action.evidence.map((block, idx) =>
                formatEvidenceBlockForMcp(
                  action,
                  idx,
                  block,
                  0,
                  Math.max(400, Math.floor(charBudget / Math.max(1, action.evidence.length))),
                ),
              )
          : [];

        return {
          action: {
            id: action.id,
            spaceId: action.spaceId,
            checkId: action.checkId,
            environmentId: action.environmentId,
            threadId: action.threadId,
            source: action.source,
            sourceRef: action.sourceRef,
            ...(operation?.actionId === action.id ? { operation } : {}),
            ...(action.source === "orchestrator" && { reviewRevision: action.reviewRevision ?? 0 }),
            kind: action.kind,
            status: action.status,
            rank: action.rank,
            ask: actionText(action, action.ask),
            summary: actionText(action, truncateChars(redactCredentials(action.summary), 1_500)),
            options: action.options.map((o) => ({
              id: o.id,
              label: actionText(action, o.label),
              ...(o.reportIntent === undefined ? {} : { reportIntent: o.reportIntent }),
              ...(o.hint === undefined ? {} : { hint: actionText(action, o.hint) }),
              ...(o.recommended === undefined ? {} : { recommended: o.recommended }),
              ...(o.replyTemplate === undefined
                ? {}
                : { replyTemplate: redactCredentials(o.replyTemplate) }),
              hasEffect: o.effect !== undefined,
            })),
            steps: JSON.parse(redactCredentialsForJson(action.steps)),
            recommendation: JSON.parse(redactCredentialsForJson(action.recommendation)),
            hasEffect: !expiredAssistance && action.effect !== null,
            effectKind: expiredAssistance ? null : (action.effect?.kind ?? null),
            ...assistanceTiming(action),
            resolvedBy: action.resolvedBy,
            ...(history
              ? { reportRecovery: JSON.parse(redactCredentialsForJson(history.reportRecovery)) }
              : {}),
            ...(issuePublication ? { issuePublication } : {}),
            ...(isIssueDraftAction(action)
              ? {
                  issueProgress: issueProgress(store, action),
                }
              : {}),
            resolution: resolution ? JSON.parse(redactCredentialsForJson(resolution)) : null,
            undo: JSON.parse(redactCredentialsForJson(action.undo)),
            createdAt: action.createdAt,
            resolvedAt: action.resolvedAt,
            snoozedUntil: action.snoozedUntil,
            evidenceCount: action.evidence.length,
            evidenceKinds: action.evidence.map((e) => e.kind),
          },
          evidence: formattedEvidence,
        };
      };

      const result = buildResponse(maxChars);
      return enforceMcpByteBudget(result, MAX_MCP_RESULT_BYTES, [
        () => {
          Object.assign(result, buildResponse(Math.min(maxChars, 8_000)));
        },
        () => {
          Object.assign(result, buildResponse(Math.min(maxChars, 4_000)));
        },
        () => {
          Object.assign(result, buildResponse(Math.min(maxChars, 1_500)));
        },
        () => {
          // A chain of stopped tasks repeats its prerequisites in each URL.
          // Trim only whole previews. Preserve the counts and the original
          // selection in every retained link, including the aggregate link.
          const recovery = result.action.reportRecovery;
          if (!recovery) return;
          const previews = recovery.stoppedItems ?? [];
          // Remove an oversized audit list before dropping all live links.
          const resolution = result.action.resolution;
          if (
            resolution?.stopItems &&
            jsonUtf8ByteLength(result) - jsonUtf8ByteLength(previews) + 2 > MAX_MCP_RESULT_BYTES
          ) {
            delete resolution.stopItems;
            recovery.stopHistoryOmitted = true;
          }
          let bytes = jsonUtf8ByteLength(result);
          while (previews.length && bytes > MAX_MCP_RESULT_BYTES) {
            recovery.hasMoreStoppedItems = true;
            bytes -= jsonUtf8ByteLength(previews.pop());
            if (previews.length) bytes--;
          }
        },
      ]).value;
    },
  } satisfies Partial<ToolHandlers>;
}
