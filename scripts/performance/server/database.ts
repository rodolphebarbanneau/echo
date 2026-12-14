import * as Fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { MASTER_ENV_ID, WORKER_ENV_ID, detIso, padId } from "./fixtures.ts";
import { prepareInserts } from "./statements.ts";

export function removeDbFiles(dbPath: string): void {
  Fs.rmSync(dbPath, { force: true });
  Fs.rmSync(`${dbPath}-wal`, { force: true });
  Fs.rmSync(`${dbPath}-shm`, { force: true });
  Fs.rmSync(`${dbPath}.writer`, { force: true });
}

export interface SeedSummary {
  readonly scale: number;
  readonly spaceIds: ReadonlyArray<string>;
  readonly projectIds: ReadonlyArray<string>;
  readonly threadIds: ReadonlyArray<string>;
  readonly checkIds: ReadonlyArray<string>;
  readonly managedThreadIds: ReadonlyArray<string>;
  readonly rowCounts: Record<string, number>;
}

function seedEnvironments(db: DatabaseSync) {
  const insertEnv = db.prepare(
    `INSERT OR REPLACE INTO environment (
      environment_id, name, role, endpoint_url, session_secret_ref, scopes_json,
      status, t3_version, capabilities_json, version_warning, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  );
  insertEnv.run(
    MASTER_ENV_ID,
    "Master Bench",
    "master",
    "http://127.0.0.1:41999",
    "master:loopback",
    JSON.stringify(["orchestration.read", "orchestration.operate"]),
    "connected",
    "0.1.16",
    JSON.stringify(["threads", "projects", "workflows", "auth.sessions"]),
    detIso(10_000),
  );
  insertEnv.run(
    WORKER_ENV_ID,
    "Worker Bench",
    "worker",
    "http://127.0.0.1:42000",
    "echo.worker.token.bench",
    JSON.stringify(["orchestration.read", "orchestration.operate"]),
    "connected",
    "0.1.16",
    JSON.stringify(["threads", "projects", "workflows"]),
    detIso(10_000),
  );
}

/**
 * Seeds a disposable SQLite database (already migrated by OrchestrationDatabase)
 * with deterministic synthetic data at `scale` spaces and `scale` threads.
 */
export function seedSyntheticDatabase(db: DatabaseSync, scale: number): SeedSummary {
  const spaceIds: string[] = [];
  const projectIds: string[] = [];
  const threadIds: string[] = [];
  const checkIds: string[] = [];
  const managedThreadIds: string[] = [];

  db.exec("BEGIN IMMEDIATE");
  try {
    seedEnvironments(db);
    const inserts = prepareInserts(db);

    const profileJson = JSON.stringify({ provider: "claudeAgent", model: "claude-sonnet-4-6" });
    const budgetsJson = JSON.stringify({
      maxWakesPerHour: 30,
      maxWakesPerDay: 200,
      maxToolCallsPerWake: 25,
    });
    const builtinRows = db
      .prepare(`SELECT id, slug FROM widget WHERE kind = 'builtin' ORDER BY slug ASC LIMIT 3`)
      .all() as Array<{ id: string; slug: string }>;

    for (let i = 1; i <= scale; i++) {
      const k = padId(i);
      const spaceId = `space_${k}`;
      const projectId = `proj_${k}`;
      const threadId = `thr_${k}`;
      const orchThreadId = `thr_orch_${k}`;
      const goalId = `goal_${k}`;
      const checkHumanId = `chk_h_${k}`;
      const checkVerifyId = `chk_v_${k}`;
      const boardId = `brd_${k}`;
      const runId = `run_${k}_01`;
      const createdAt = detIso(i * 10);
      const assignmentRev = i;

      spaceIds.push(spaceId);
      projectIds.push(projectId);
      threadIds.push(threadId);
      checkIds.push(checkVerifyId);

      inserts.insertSpace.run(
        spaceId,
        `Space ${k}`,
        "#4f7cff",
        `Synthetic workspace description for space ${k}`,
        i <= 3 ? 1 : 0,
        i - 1,
        orchThreadId,
        createdAt,
        createdAt,
      );
      inserts.insertPolicy.run(spaceId, profileJson, budgetsJson, createdAt);
      inserts.insertMember.run(spaceId, MASTER_ENV_ID, projectId, createdAt);
      inserts.insertRule.run(
        `rule_${k}_a`,
        spaceId,
        `Keep changes focused for space ${k}.`,
        createdAt,
      );
      inserts.insertRule.run(
        `rule_${k}_b`,
        spaceId,
        `Run unit verification before landing in space ${k}.`,
        detIso(i * 10 + 1),
      );

      inserts.insertGoal.run(goalId, spaceId, `Deliver milestone ${k}`, createdAt);
      inserts.insertCheck.run(
        checkHumanId,
        goalId,
        `Manual review complete for ${k}`,
        0,
        "human",
        "none",
        JSON.stringify({ kind: "none" }),
      );
      inserts.insertCheck.run(
        checkVerifyId,
        goalId,
        `Artifact file exists for ${k}`,
        1,
        "echo",
        "file_exists",
        JSON.stringify({
          kind: "file_exists",
          environmentId: MASTER_ENV_ID,
          projectId,
          relativePath: `docs/milestone-${k}.md`,
        }),
      );

      inserts.insertBoard.run(boardId, spaceId);
      for (let w = 0; w < builtinRows.length; w++) {
        const bwConfig = w === 0 ? JSON.stringify({ scope: spaceId }) : "{}";
        inserts.insertBoardWidget.run(`bw_${k}_${w}`, boardId, builtinRows[w]!.id, w, bwConfig);
      }

      const isManaged = i % 2 === 1;
      inserts.insertAssignment.run(
        MASTER_ENV_ID,
        threadId,
        spaceId,
        isManaged ? "worker" : "discovery",
        assignmentRev,
      );
      if (isManaged) {
        managedThreadIds.push(threadId);
        inserts.insertManaged.run(MASTER_ENV_ID, threadId, spaceId);
        inserts.insertBoundary.run(
          MASTER_ENV_ID,
          threadId,
          assignmentRev,
          spaceId,
          createdAt,
          runId,
        );
      }
      inserts.insertLink.run(`lnk_${k}`, checkVerifyId, MASTER_ENV_ID, threadId, createdAt);

      const fevHistId = `fev_hist_${k}`;
      const payloadJson = JSON.stringify({
        spaceId,
        assignmentRevision: assignmentRev,
        projectId,
        status: "completed",
        resultDigest: `digest_${k}_01`,
        sourceDigest: `src_${k}_01`,
        sourceRevision: 1,
        captureState: "complete",
        threadTitle: `Worker thread ${k}`,
        latestReply: `Completed synthetic implementation task ${k}. All local checks passed cleanly.`,
      });
      inserts.insertFleetEvent.run(
        fevHistId,
        MASTER_ENV_ID,
        threadId,
        runId,
        "run_settled",
        payloadJson,
        `worker_result:${JSON.stringify([MASTER_ENV_ID, threadId, runId, 1])}`,
        detIso(i * 10 + 3),
        detIso(i * 10 + 4),
      );

      // Add a second historical fleet event per thread (some unprocessed for tail queries)
      const fevReqId = `fev_req_${k}`;
      const leaveUnprocessed = i % 20 === 0;
      inserts.insertFleetEvent.run(
        fevReqId,
        MASTER_ENV_ID,
        threadId,
        runId,
        "needs_input",
        JSON.stringify({
          spaceId,
          assignmentRevision: assignmentRev,
          projectId,
          requestId: `req_hist_${k}`,
          source: "t3_request",
          kind: "input",
          title: `Clarify rollout for ${k}`,
          detail: `Provide confirmation for milestone ${k}.`,
          threadTitle: `Worker thread ${k}`,
          userOnly: false,
        }),
        `needs_input:${JSON.stringify([MASTER_ENV_ID, threadId])}:req_hist_${k}`,
        detIso(i * 10 + 2),
        leaveUnprocessed ? null : detIso(i * 10 + 3),
      );

      if (isManaged) {
        inserts.insertCapture.run(
          MASTER_ENV_ID,
          threadId,
          runId,
          spaceId,
          assignmentRev,
          projectId,
          detIso(i * 10 + 3),
          detIso(i * 10 + 3),
          fevHistId,
          `cap_digest_${k}`,
          detIso(i * 10 + 3),
        );
        const handledAt = i % 4 === 1 ? null : detIso(i * 10 + 6);
        inserts.insertWorkerResult.run(
          fevHistId,
          spaceId,
          MASTER_ENV_ID,
          threadId,
          runId,
          assignmentRev,
          detIso(i * 10 + 3),
          JSON.stringify({
            outcome: "completed",
            summary: `Worker ${k} finished milestone work.`,
            structured: true,
            truncated: false,
            analysisRequired: false,
            title: `Worker thread ${k}`,
            checkIds: [checkVerifyId],
            captured: true,
            analysis: "not_required",
            coverage: "complete",
            projectId,
            digest: `src_${k}_01`,
            sourceRevision: 1,
          }),
          JSON.stringify([
            {
              id: `item_${k}_1`,
              kind: "task",
              text: `Verify milestone ${k} rollout`,
              origin: "structured",
            },
          ]),
          handledAt,
          fevHistId,
        );
        if (i <= 40 || i % 5 === 1) {
          const jobState = i <= 20 ? "pending" : "finished";
          inserts.insertWorkerJob.run(
            "verification",
            fevHistId,
            spaceId,
            assignmentRev,
            jobState,
            detIso(i * 10 + 4),
          );
        }
      }

      // Actions: 30% open, 10% snoozed, 60% resolved
      const status = i % 10 < 3 ? "open" : i % 10 === 3 ? "snoozed" : "resolved";
      const source = i % 2 === 0 ? "t3_request" : "engine";
      const sourceRef = source === "t3_request" ? `req_open_${k}` : `proposal_${k}`;
      inserts.insertAction.run(
        `act_${k}`,
        spaceId,
        checkVerifyId,
        MASTER_ENV_ID,
        threadId,
        source,
        sourceRef,
        `${source}:${JSON.stringify([MASTER_ENV_ID, threadId])}:${sourceRef}`,
        source === "t3_request" ? "input" : "review",
        (i % 40) + 5,
        `Confirm step for space ${k}`,
        `Synthetic action summary for space ${k} covering milestone validation and deployment notes.`,
        JSON.stringify([
          { id: "approve", label: "Approve" },
          { id: "reject", label: "Reject" },
        ]),
        JSON.stringify(
          source === "t3_request"
            ? [{ id: "step1", kind: "text", heading: "Confirm", question: `Proceed with ${k}?` }]
            : [],
        ),
        JSON.stringify([
          {
            kind: "excerpt",
            title: `Thread ${k} summary`,
            markdown: `Synthetic evidence excerpt for ${k}. `.repeat(6),
            provenance: {
              source: "t3_thread",
              environmentId: MASTER_ENV_ID,
              threadId,
              readAt: createdAt,
            },
          },
        ]),
        status,
        status === "snoozed" ? detIso(50_000) : null,
        createdAt,
        status === "resolved" ? detIso(i * 10 + 5) : null,
        assignmentRev,
      );

      inserts.insertWake.run(
        `wake_${k}`,
        spaceId,
        `Thread "Worker thread ${k}" settled (completed)`,
        JSON.stringify([fevHistId]),
        "settled",
        orchThreadId,
        `orch_run_${k}`,
        detIso(i * 10 + 4),
        detIso(i * 10 + 8),
      );
      if (i <= Math.min(10, scale)) {
        inserts.insertPendingWake.run(
          `pending_${k}`,
          spaceId,
          `Queued review for space ${k}`,
          "[]",
          detIso(i * 10 + 9),
        );
      }

      inserts.insertEffect.run(
        `eff_${k}`,
        JSON.stringify({
          kind: "send_message",
          environmentId: MASTER_ENV_ID,
          threadId,
          message: `Check ${k}`,
        }),
        `pdig_${k}`,
        `cmd_${k}`,
        detIso(i * 10 + 1),
        detIso(i * 10 + 2),
        spaceId,
      );

      inserts.insertActivity.run(
        `actv_${k}_a`,
        detIso(i * 10),
        "space.created",
        "space",
        spaceId,
        JSON.stringify({ name: `Space ${k}` }),
      );
      inserts.insertActivity.run(
        `actv_${k}_b`,
        detIso(i * 10 + 4),
        "worker.reported",
        "worker_result",
        fevHistId,
        JSON.stringify({ spaceId }),
      );

      if (i <= 250) {
        inserts.insertMutation.run(
          `user:bench\u001fecho.spaces.update\u001fmut_${k}`,
          "echo.spaces.update",
          detIso(i * 10),
        );
      }
    }

    db.prepare(
      `INSERT INTO schema_meta (key, value) VALUES ('revision', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(String(scale * 4));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  const tables = [
    "space",
    "space_project",
    "goal",
    "goal_check",
    "thread_assignment",
    "managed_thread",
    "thread_link",
    "action",
    "fleet_event",
    "worker_capture",
    "worker_result",
    "worker_job",
    "wake",
    "effect_row",
    "activity",
  ];
  const rowCounts: Record<string, number> = {};
  for (const table of tables) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    rowCounts[table] = Number(row.n);
  }

  return { scale, spaceIds, projectIds, threadIds, checkIds, managedThreadIds, rowCounts };
}
