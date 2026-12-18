import {
  boundedWorkerRead,
  readWorkerOperation,
  type WorkerOperations,
} from "./WorkerOperations.ts";
import type { EnvironmentId, RunId, ThreadId } from "@echo/contracts";
import {
  isAssistanceViewDiagnostic,
  readSupervisedAssistanceStatus,
} from "../engine/assistanceDiagnostics.ts";
import { wrapUntrustedWorkerOutput } from "../engine/WakePacket.ts";
import type { AssistanceStatusCheck } from "../engine/WorkerInbox.ts";
import type { RunWaitInput } from "../engine/WorkerWaits.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import {
  MAX_MCP_RESULT_BYTES,
  enforceMcpByteBudget,
  sliceUtf16Safe,
  truncateChars,
} from "./mcpResponseBudget.ts";
import {
  assertThreadInSpace,
  requireSpaceScope,
  requireNonEmptyString,
  redactCredentialsForJson,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";

export function createWorkerInboxTools(
  {
    dispatcher,
    store,
    mirror,
    threads,
    gateway,
  }: Pick<ToolServices, "dispatcher" | "store" | "mirror" | "threads" | "gateway">,
  operations: WorkerOperations,
) {
  return {
    async echo_read_worker_result({ binding, args }) {
      const scope = requireSpaceScope(binding);
      const id = typeof args.resultId === "string" ? args.resultId : "";
      const inbox = dispatcher.inbox;
      const report = id ? inbox.read(scope, id) : null;
      const beforeRevision = report
        ? store.getThreadAssignment(report.environmentId, report.threadId)?.revision
        : undefined;
      const sections = Array.isArray(args.sections) ? args.sections.map(String) : [];
      const entries: unknown[] = [];
      if (!report) entries.push(...inbox.recent(scope, 80));
      else {
        const { items, changes, verification, evidence, corrections, analysisCoverage, ...header } =
          report;
        entries.push({ section: "summary", ...header });
        if (analysisCoverage) {
          const { covered, omitted, submitted, ...metadata } = analysisCoverage;
          entries.push({
            section: "analysisCoverage",
            ...metadata,
            covered: covered.length,
            omitted: omitted.length,
            submitted: submitted.length,
          });
          if (sections.includes("source"))
            for (const [kind, ranges] of Object.entries({ covered, omitted, submitted }))
              for (let i = 0; i < ranges.length; i += 32)
                entries.push({
                  section: "analysisCoverage",
                  kind,
                  ranges: ranges.slice(i, i + 32),
                });
        }
        for (const entry of corrections ?? []) entries.push({ section: "correction", ...entry });
        for (const [section, values] of Object.entries({ changes, verification, evidence })) {
          if (!sections.length || sections.includes(section))
            for (const text of values) entries.push({ section, text });
        }
        const operations = new Map(
          store.database.db
            .prepare(
              `SELECT item_id,id FROM worker_operation
          WHERE result_id=? AND space_id=? AND item_id IS NOT NULL ORDER BY rowid`,
            )
            .all(id, scope)
            .map((op) => [op.item_id, readWorkerOperation(store, scope, String(op.id))?.summary]),
        );
        for (const item of items) {
          const section = {
            decision: "decisions",
            task: "nextSteps",
            blocker: "blockers",
            review: "review",
          }[item.kind];
          if (!sections.length || sections.includes("items") || sections.includes(section))
            entries.push({ section, ...item, operation: operations.get(item.id) });
        }
        if (sections.includes("source")) {
          const text = inbox.evidence(scope, id);
          for (let start = 0; start < text.length;) {
            const value = sliceUtf16Safe(text, start, 600).slice;
            if (!value.length) break;
            entries.push({ section: "source", start, end: start + value.length, text: value });
            start += value.length;
          }
        }
      }
      const stamp = sha256Hex(
        canonicalJson([scope, id, report?.revision ?? null, sections, entries]),
      ).slice(0, 24);
      const cursor = typeof args.cursor === "string" ? args.cursor.split(".") : null;
      const start = Number(cursor?.[1] ?? args.offset ?? 0);
      if (
        (cursor && cursor[0] !== stamp) ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        start > entries.length
      )
        throw new Error("This report changed. Restart the read from the beginning.");
      const page: unknown[] = [];
      const content = () => wrapUntrustedWorkerOutput("worker report", JSON.stringify(page));
      for (const entry of entries.slice(start, start + 32)) {
        page.push(entry);
        if (Buffer.byteLength(JSON.stringify(content())) > MAX_MCP_RESULT_BYTES - 1024) {
          page.pop();
          break;
        }
      }
      if (!page.length && entries.length > start)
        throw new Error("Report item too large. Request a narrower section or inspect its source.");
      const end = start + page.length;
      let assistanceStatus = null;
      if (report && start === 0) {
        assistanceStatus = await boundedWorkerRead(
          readSupervisedAssistanceStatus({
            store,
            gateway,
            mirror,
            spaceId: scope,
            environmentId: report.environmentId,
            threadId: report.threadId,
            fallbackTitle: report.title,
          }),
        );
        if (assistanceStatus) {
          inbox.read(scope, id);
          if (
            store.getThreadAssignment(report.environmentId, report.threadId)?.revision !==
            beforeRevision
          ) {
            throw new Error("Worker changed Spaces while reading.");
          }
        }
      }
      return {
        resultId: id,
        revision: report?.revision,
        content: content(),
        truncated: end < entries.length,
        nextOffset: end < entries.length ? end : null,
        nextCursor: end < entries.length ? stamp + "." + end : null,
        ...(assistanceStatus ? { assistanceStatus } : {}),
      };
    },

    echo_propose_extraction_corrections({ binding, args, commit }) {
      const spaceId = requireSpaceScope(binding);
      if (Object.keys(args).some((key) => key !== "items"))
        throw new Error("Provide only items for human review.");
      return commit(() => dispatcher.inbox.proposeExtractionCorrections(spaceId, args.items));
    },

    async echo_account_item({ binding, args, commit }) {
      // A coordinator's free-text reason is not evidence that the viewer is
      // usable. Probe once, outside the write transaction, only when needed.
      const spaceId = requireSpaceScope(binding);
      let viewer: AssistanceStatusCheck | undefined;
      if (args.outcome === "handled") {
        const report = dispatcher.inbox.read(spaceId, requireNonEmptyString(args, "resultId"));
        const selected = new Set([
          args.itemId,
          ...(Array.isArray(args.relatedItemIds) ? args.relatedItemIds : []),
        ]);
        if (
          report.items.some(
            (item) =>
              selected.has(item.id) &&
              item.kind === "blocker" &&
              !item.disposition &&
              isAssistanceViewDiagnostic(item.text, item.options),
          )
        ) {
          const { environmentId, threadId } = report;
          const owner = store.getThreadAssignment(environmentId, threadId);
          if (owner?.spaceId === spaceId) {
            const status = await readSupervisedAssistanceStatus({
              store,
              gateway,
              mirror,
              spaceId,
              environmentId,
              threadId,
              fallbackTitle: report.title,
            });
            if (status)
              viewer = { environmentId, threadId, assignmentRevision: owner.revision, status };
          }
        }
      }
      return commit(() => {
        const related = args.relatedItemIds ?? [];
        if (
          !Array.isArray(related) ||
          !related.every((id) => typeof id === "string" && id.trim()) ||
          (related.length && args.outcome === "correct")
        )
          throw new Error(
            "Expected an array of related item IDs for handled, blocked, or waiting.",
          );
        let run: RunWaitInput | undefined;
        if (args.run !== undefined) {
          if (typeof args.run !== "object" || args.run === null || Array.isArray(args.run)) {
            throw new Error(
              "Expected run to be an object with environmentId, threadId, and runId.",
            );
          }
          const raw = args.run as Record<string, unknown>;
          run = {
            environmentId: requireNonEmptyString(raw, "environmentId"),
            threadId: requireNonEmptyString(raw, "threadId"),
            runId: requireNonEmptyString(raw, "runId"),
          };
        }
        if (args.outcome === "correct") {
          if (run !== undefined)
            throw new Error("The run target is only valid with outcome waiting.");
          if (args.itemId !== "review") throw new Error("Apply corrections to the report review.");
          return dispatcher.inbox.correct(
            requireSpaceScope(binding),
            requireNonEmptyString(args, "resultId"),
            args.revision,
            requireNonEmptyString(args, "reason"),
            args.candidates,
            args.replaceIds,
          );
        }
        return dispatcher.inbox.account(
          requireSpaceScope(binding),
          requireNonEmptyString(args, "resultId"),
          requireNonEmptyString(args, "itemId"),
          requireNonEmptyString(args, "outcome"),
          requireNonEmptyString(args, "reason"),
          typeof args.reference === "string" && args.reference.trim() ? args.reference : undefined,
          typeof args.revision === "number" ? args.revision : undefined,
          related,
          run,
          viewer,
        );
      });
    },

    async echo_read_operation({ binding, args }) {
      await operations.reconcile(
        requireSpaceScope(binding),
        requireNonEmptyString(args, "operationId"),
      );
      const row = readWorkerOperation(
        store,
        requireSpaceScope(binding),
        requireNonEmptyString(args, "operationId"),
      );
      if (!row) throw new Error("Unknown worker operation.");
      return { state: row.state, result: row.result };
    },

    async echo_read_thread({ binding, args }) {
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const maxChars =
        typeof args.maxChars === "number"
          ? Math.min(16_000, Math.max(500, Math.floor(args.maxChars)))
          : 8_000;
      // Root may span Spaces, but must never discover private conversations
      // or internal threads by passing an arbitrary environment and thread ID.
      const runId =
        args.runId === undefined ? undefined : (requireNonEmptyString(args, "runId") as RunId);
      const assertReadable = (target: RunId | null | undefined) => {
        const owner = binding.spaceId ?? store.resolveThreadSpace(environmentId, threadId);
        const assignment = store.getThreadAssignment(environmentId, threadId);
        const shell = mirror?.getThreadShell(environmentId, threadId) ?? null;
        if (
          !owner ||
          !assignment ||
          !store.workerCapture.canReadRun(
            assignment,
            target ?? shell?.latestRunId ?? null,
            shell,
          ) ||
          store.getSpace(owner)?.status !== "active" ||
          mirror
            ?.getThreadShell(environmentId, threadId)
            ?.projectId?.startsWith("echo_internal_") ||
          (store.fleet.getEnvironment(environmentId)?.role === "master" &&
            threads.listOrchestratorThreadIds().has(threadId))
        ) {
          throw new Error("Scope violation: This is not a confirmed worker in an active Space.");
        }
        assertThreadInSpace(store, owner, environmentId, threadId);
        return assignment.revision;
      };
      const before = assertReadable(runId);
      const ownerSpace = binding.spaceId ?? store.resolveThreadSpace(environmentId, threadId);
      const offset =
        typeof args.offset === "number" && Number.isSafeInteger(args.offset)
          ? Math.max(0, args.offset)
          : 0;
      const [digest, assistanceStatus] = await boundedWorkerRead(
        Promise.all([
          gateway.readThreadDigest(environmentId, threadId, maxChars, runId, offset),
          ownerSpace && offset === 0
            ? readSupervisedAssistanceStatus({
                store,
                gateway,
                mirror,
                spaceId: ownerSpace,
                environmentId,
                threadId,
              })
            : Promise.resolve(null),
        ]),
      );
      if (runId && digest.runId !== runId) throw new Error("Could not verify the requested run.");
      if (
        digest.environmentId !== environmentId ||
        digest.threadId !== threadId ||
        assertReadable(digest.runId) !== before
      )
        throw new Error("Worker changed Spaces while reading.");
      const MAX_CHANGED_FILES = 40;
      const MAX_PULL_REQUESTS = 10;
      const current = mirror?.getThreadShell(environmentId, threadId);
      const pendingRequests = digest.pendingRequests
        .filter(
          (req) =>
            !req.userOnly &&
            !req.nativeOnly &&
            !req.incomplete &&
            !current?.pendingRequests.some(
              (pending) => pending.requestId === req.requestId && pending.userOnly,
            ),
        )
        .slice(0, 10)
        .map((req) => ({
          requestId: req.requestId,
          source: req.source,
          kind: req.kind,
          title: wrapUntrustedWorkerOutput("worker request", req.title),
          ...(req.options ? { options: JSON.parse(redactCredentialsForJson(req.options)) } : {}),
          ...(req.steps ? { steps: JSON.parse(redactCredentialsForJson(req.steps)) } : {}),
          detail:
            req.detail.length > 0
              ? wrapUntrustedWorkerOutput(
                  `request:${environmentId}:${threadId}:${req.requestId}`,
                  truncateChars(req.detail, 1_000),
                )
              : "",
          ...(req.kind === "approval" || req.command === undefined
            ? {}
            : {
                command: wrapUntrustedWorkerOutput(
                  `command:${environmentId}:${threadId}:${req.requestId}`,
                  truncateChars(req.command, 500),
                ),
              }),
        }));

      let replySliceChars = maxChars;
      const makePayload = (replyLimit: number, fileLimit: number) => {
        const truncatedReply = digest.latestReply.length > replyLimit;
        const slicedReply = sliceUtf16Safe(digest.latestReply, 0, replyLimit).slice;
        return {
          environmentId: digest.environmentId,
          threadId: digest.threadId,
          title: wrapUntrustedWorkerOutput("worker title", digest.title),
          status: digest.status,
          runId: digest.runId ?? null,
          offset,
          truncated: truncatedReply || !!digest.truncated,
          nextOffset: truncatedReply ? offset + slicedReply.length : (digest.nextOffset ?? null),
          totalChars: digest.totalChars ?? digest.latestReply.length,
          latestReply: wrapUntrustedWorkerOutput(
            `thread:${environmentId}:${threadId}`,
            slicedReply,
          ),
          ...(truncatedReply
            ? { latestReplyTruncated: true, latestReplyTotalChars: digest.latestReply.length }
            : {}),
          pendingRequests,
          changedFiles: digest.changedFiles.slice(0, fileLimit),
          ...(digest.changedFiles.length > fileLimit
            ? { changedFilesTotal: digest.changedFiles.length }
            : {}),
          pullRequests: digest.pullRequests.slice(0, MAX_PULL_REQUESTS),
          ...(assistanceStatus ? { assistanceStatus } : {}),
        };
      };

      let resultObj = makePayload(replySliceChars, MAX_CHANGED_FILES);
      const bounded = enforceMcpByteBudget(resultObj, MAX_MCP_RESULT_BYTES, [
        () => {
          replySliceChars = Math.min(replySliceChars, 12_000);
          resultObj = Object.assign(resultObj, makePayload(replySliceChars, 25));
        },
        () => {
          replySliceChars = Math.min(replySliceChars, 6_000);
          resultObj = Object.assign(resultObj, makePayload(replySliceChars, 10));
        },
        () => {
          replySliceChars = Math.min(replySliceChars, 2_500);
          resultObj = Object.assign(resultObj, makePayload(replySliceChars, 5));
        },
      ]);
      return bounded.value;
    },
  } satisfies Partial<ToolHandlers>;
}
