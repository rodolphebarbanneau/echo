import { boundedWorkerRead } from "./WorkerOperations.ts";
import type { EnvironmentId, RunId, ThreadId } from "@echo/contracts";
import { wrapUntrustedWorkerOutput } from "../engine/WakePacket.ts";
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

export function createWorkerInboxTools({
  dispatcher,
  store,
  mirror,
  threads,
  gateway,
}: Pick<ToolServices, "dispatcher" | "store" | "mirror" | "threads" | "gateway">) {
  return {
    echo_read_worker_result({ binding, args }) {
      const scope = requireSpaceScope(binding);
      const id = typeof args.resultId === "string" ? args.resultId : "";
      const inbox = dispatcher.inbox;
      const report = id ? inbox.read(scope, id) : null;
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
              `SELECT item_id,id,state FROM worker_operation
          WHERE result_id=? AND space_id=? AND item_id IS NOT NULL ORDER BY rowid`,
            )
            .all(id, scope)
            .map((op) => [op.item_id, { operationId: op.id, state: op.state }]),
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
      return {
        resultId: id,
        revision: report?.revision,
        content: content(),
        truncated: end < entries.length,
        nextOffset: end < entries.length ? end : null,
        nextCursor: end < entries.length ? stamp + "." + end : null,
      };
    },

    echo_account_item({ binding, args, commit }) {
      return commit(() => {
        const related = args.relatedItemIds ?? [];
        if (
          !Array.isArray(related) ||
          !related.every((id) => typeof id === "string" && id.trim()) ||
          (related.length && args.outcome === "correct")
        )
          throw new Error("Expected an array of related item IDs for handled or blocked.");
        if (args.outcome === "correct") {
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
          typeof args.reference === "string" ? args.reference : undefined,
          typeof args.revision === "number" ? args.revision : undefined,
          related,
        );
      });
    },

    echo_read_operation({ binding, args }) {
      const row = store.database.db
        .prepare("SELECT state,response_json FROM worker_operation WHERE id=? AND space_id=?")
        .get(requireNonEmptyString(args, "operationId"), requireSpaceScope(binding));
      if (!row) throw new Error("Unknown worker operation.");
      return {
        state: row.state,
        result: row.response_json ? JSON.parse(String(row.response_json)) : null,
      };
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
      const offset =
        typeof args.offset === "number" && Number.isSafeInteger(args.offset)
          ? Math.max(0, args.offset)
          : 0;
      const digest = await boundedWorkerRead(
        gateway.readThreadDigest(environmentId, threadId, maxChars, runId, offset),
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
