import * as Fs from "node:fs";
import * as Path from "node:path";
import type { DatabaseSync } from "node:sqlite";

export const MASTER_ENV_ID = "env_master_bench";
export const WORKER_ENV_ID = "env_worker_bench";

const BASE_EPOCH_MS = Date.parse("2026-12-01T00:00:00.000Z");

export function detIso(offsetSeconds: number): string {
  return new Date(BASE_EPOCH_MS + offsetSeconds * 1000).toISOString();
}

export function padId(n: number): string {
  return String(n).padStart(4, "0");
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

    const insertSpace = db.prepare(
      `INSERT INTO space (id, name, color, description, pinned, position, status, orchestrator_thread_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    );
    const insertPolicy = db.prepare(
      `INSERT INTO space_policy (
        space_id, handle_small_things, review_enabled, review_max_rounds,
        landing_mode, landing_branches_json, protected_branches_json, thread_runtime_mode,
        machines_json, orchestrator_profile_json, worker_model_selection_json, budgets_json, updated_at
      ) VALUES (?, 1, 1, 3, 'ask', '[]', '["main","master","production"]', 'auto', '[]', ?, NULL, ?, ?)`,
    );
    const insertMember = db.prepare(
      `INSERT INTO space_project (space_id, environment_id, project_id, added_at) VALUES (?, ?, ?, ?)`,
    );
    const insertRule = db.prepare(
      `INSERT INTO learned_rule (id, space_id, text, enabled, source_action_id, created_at) VALUES (?, ?, ?, 1, NULL, ?)`,
    );
    const insertGoal = db.prepare(
      `INSERT INTO goal (id, space_id, title, due_at, close_mode, status, loop_enabled, loop_schedule, created_at, achieved_at)
       VALUES (?, ?, ?, NULL, 'all_checks', 'active', 0, NULL, ?, NULL)`,
    );
    const insertCheck = db.prepare(
      `INSERT INTO goal_check (
        id, goal_id, text, position, status, decider, verifier_kind, verifier_config_json,
        verifier_approval_digest, expected_proof, met, held_open
      ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL, 0, 0)`,
    );
    const insertBoard = db.prepare(
      `INSERT INTO board (id, space_id, slug, title, position) VALUES (?, ?, 'board', 'Board', 0)`,
    );
    const insertBoardWidget = db.prepare(
      `INSERT INTO board_widget (id, board_id, widget_id, size, position, hidden, config_json)
       VALUES (?, ?, ?, 's', ?, 0, ?)`,
    );
    const insertAssignment = db.prepare(
      `INSERT INTO thread_assignment (environment_id, thread_id, space_id, source, revision)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const insertManaged = db.prepare(
      `INSERT INTO managed_thread (environment_id, thread_id, space_id, launched_by_echo, managed, purpose, auto_follow_ups, review_round)
       VALUES (?, ?, ?, 1, 1, 'work', 0, 0)`,
    );
    const insertLink = db.prepare(
      `INSERT INTO thread_link (id, check_id, environment_id, thread_id, role, status, created_by, created_at)
       VALUES (?, ?, ?, ?, 'works_for', 'linked', 'user', ?)`,
    );
    const insertBoundary = db.prepare(
      `INSERT INTO worker_capture_boundary (environment_id, thread_id, assignment_revision, space_id, created_at, from_start, adopt_run_id)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    );
    const insertCapture = db.prepare(
      `INSERT INTO worker_capture (
        environment_id, thread_id, run_id, space_id, assignment_revision, role,
        project_id, ordinal, native_status, completed_at, observed_at, capture_state,
        event_id, source_digest, source_revision, attempts, retry_at, shell_revision
      ) VALUES (?, ?, ?, ?, ?, 'work', ?, 1, 'completed', ?, ?, 'complete', ?, ?, 1, 0, 0, ?)`,
    );
    const insertAction = db.prepare(
      `INSERT INTO action (
        id, space_id, check_id, environment_id, thread_id, source, source_ref, dedupe_key,
        kind, rank, ask, summary, options_json, steps_json, recommendation_json, evidence_json,
        effect_json, payload_digest, status, snoozed_until, resolved_by, resolution_json,
        undo_json, created_at, resolved_at, created_revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
    );
    const insertFleetEvent = db.prepare(
      `INSERT INTO fleet_event (id, environment_id, thread_id, run_id, type, payload_json, dedupe_key, observed_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertWorkerResult = db.prepare(
      `INSERT INTO worker_result (
        id, space_id, environment_id, thread_id, run_id, assignment_revision, received_at,
        report_json, items_json, wake_id, attempts, handled_at, revision, source_event_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, 1, ?)`,
    );
    const insertWorkerJob = db.prepare(
      `INSERT INTO worker_job (kind, source_id, space_id, owner_revision, state, attempts, generation, due_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
    );
    const insertWake = db.prepare(
      `INSERT INTO wake (id, space_id, reason, events_json, status, orchestrator_thread_id, run_id, tool_calls, created_at, settled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 2, ?, ?)`,
    );
    const insertPendingWake = db.prepare(
      `INSERT INTO pending_wake (id, space_id, reason, events_json, created_at) VALUES (?, ?, ?, ?, ?)`,
    );
    const insertEffect = db.prepare(
      `INSERT INTO effect_row (
        id, action_id, wake_id, effect_class, kind, payload_json, payload_digest,
        gate_verdict, gate_reason, status, t3_command_id, attempts, created_at, finished_at, space_id
      ) VALUES (?, NULL, NULL, 'reversible', 'send_message', ?, ?, 'allow', 'bench', 'done', ?, 1, ?, ?, ?)`,
    );
    const insertActivity = db.prepare(
      `INSERT INTO activity (id, at, actor, verb, subject_type, subject_id, detail_json)
       VALUES (?, ?, 'system:bench', ?, ?, ?, ?)`,
    );
    const insertMutation = db.prepare(
      `INSERT INTO client_mutation (mutation_id, method, response_json, created_at) VALUES (?, ?, '{}', ?)`,
    );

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

      insertSpace.run(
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
      insertPolicy.run(spaceId, profileJson, budgetsJson, createdAt);
      insertMember.run(spaceId, MASTER_ENV_ID, projectId, createdAt);
      insertRule.run(`rule_${k}_a`, spaceId, `Keep changes focused for space ${k}.`, createdAt);
      insertRule.run(
        `rule_${k}_b`,
        spaceId,
        `Run unit verification before landing in space ${k}.`,
        detIso(i * 10 + 1),
      );

      insertGoal.run(goalId, spaceId, `Deliver milestone ${k}`, createdAt);
      insertCheck.run(
        checkHumanId,
        goalId,
        `Manual review complete for ${k}`,
        0,
        "human",
        "none",
        JSON.stringify({ kind: "none" }),
      );
      insertCheck.run(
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

      insertBoard.run(boardId, spaceId);
      for (let w = 0; w < builtinRows.length; w++) {
        const bwConfig = w === 0 ? JSON.stringify({ scope: spaceId }) : "{}";
        insertBoardWidget.run(`bw_${k}_${w}`, boardId, builtinRows[w]!.id, w, bwConfig);
      }

      const isManaged = i % 2 === 1;
      insertAssignment.run(
        MASTER_ENV_ID,
        threadId,
        spaceId,
        isManaged ? "worker" : "discovery",
        assignmentRev,
      );
      if (isManaged) {
        managedThreadIds.push(threadId);
        insertManaged.run(MASTER_ENV_ID, threadId, spaceId);
        insertBoundary.run(MASTER_ENV_ID, threadId, assignmentRev, spaceId, createdAt, runId);
      }
      insertLink.run(`lnk_${k}`, checkVerifyId, MASTER_ENV_ID, threadId, createdAt);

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
      insertFleetEvent.run(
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
      insertFleetEvent.run(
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
        insertCapture.run(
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
        insertWorkerResult.run(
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
          insertWorkerJob.run(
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
      insertAction.run(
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

      insertWake.run(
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
        insertPendingWake.run(
          `pending_${k}`,
          spaceId,
          `Queued review for space ${k}`,
          "[]",
          detIso(i * 10 + 9),
        );
      }

      insertEffect.run(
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

      insertActivity.run(
        `actv_${k}_a`,
        detIso(i * 10),
        "space.created",
        "space",
        spaceId,
        JSON.stringify({ name: `Space ${k}` }),
      );
      insertActivity.run(
        `actv_${k}_b`,
        detIso(i * 10 + 4),
        "worker.reported",
        "worker_result",
        fevHistId,
        JSON.stringify({ spaceId }),
      );

      if (i <= 250) {
        insertMutation.run(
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

/**
 * Prepares a disposable synthetic echoHome with a pre-created widgets/.git
 * directory so WidgetRepository never invokes `git` subprocesses.
 */
export function prepareSyntheticEchoHome(baseDir: string, name: string): string {
  const echoHome = Path.join(baseDir, name);
  Fs.mkdirSync(Path.join(echoHome, "widgets", ".git"), { recursive: true });
  Fs.mkdirSync(Path.join(echoHome, "orchestrators", "root"), { recursive: true });
  return echoHome;
}

export function createSyntheticHost(echoHome: string) {
  const secrets = new Map<string, string>();
  return {
    echoHome,
    masterEnvironmentId: MASTER_ENV_ID,
    masterLoopbackUrl: "http://127.0.0.1:41999",
    masterName: "Master Bench",
    masterVersion: "0.1.16",
    getMasterLoopbackToken: async () => "bench-loopback-token",
    getSecret: async (key: string) => secrets.get(key) ?? null,
    setSecret: async (key: string, value: string) => {
      secrets.set(key, value);
    },
    deleteSecret: async (key: string) => {
      secrets.delete(key);
    },
    registerOrchestratorMcp: async () => {},
    revokeMasterSession: async () => true,
  };
}

export function createSyntheticSandbox() {
  return {
    run: async () => ({
      tree: { kind: "empty", message: "ok" },
      data: { ok: true },
      durationMs: 1,
    }),
  };
}

export function buildSyntheticThreadShells(
  scale: number,
  generation: number,
  options?: { readonly mutatedFraction?: number; readonly withReplies?: boolean },
) {
  const mutatedEvery = options?.mutatedFraction
    ? Math.max(1, Math.round(1 / options.mutatedFraction))
    : 1;
  const shells = [];
  for (let i = 1; i <= scale; i++) {
    const k = padId(i);
    const mutated = generation === 0 || i % mutatedEvery === 0;
    const runNum = mutated ? generation + 1 : 1;
    const runId = `run_${k}_${String(runNum).padStart(2, "0")}`;
    const isWaiting = i % 10 === 0;
    const isCompleted = !isWaiting && i % 2 === 1;
    const status = isWaiting ? "waiting" : isCompleted ? "completed" : "working";
    shells.push({
      environmentId: MASTER_ENV_ID,
      threadId: `thr_${k}`,
      projectId: `proj_${k}`,
      createdAt: detIso(i * 10),
      title: `Worker thread ${k} — synthetic task implementation`,
      status,
      nativeStatus: status === "working" ? "running" : status,
      latestRunId: runId,
      activeRunId: status === "working" ? runId : null,
      ...(options?.withReplies && isCompleted
        ? {
            latestReply: `Completed run ${runNum} for milestone ${k}. Updated modules and verified assertions.`,
          }
        : {}),
      hasPendingWork: status === "working",
      settled: isCompleted,
      branch: `feat/milestone-${k}`,
      pendingRequests: isWaiting
        ? [
            {
              requestId: `req_live_${k}_${runNum}`,
              runId,
              source: "t3_request" as const,
              kind: "input" as const,
              title: `Confirm deployment option for ${k}`,
              detail: `Should milestone ${k} enable strict validation mode?`,
              options: [
                { id: "yes", label: "Yes, enable strict mode" },
                { id: "no", label: "No, keep default" },
              ],
            },
          ]
        : [],
      pendingRequestsComplete: true,
      updatedAt: mutated ? detIso(10_000 + generation * 100 + i) : detIso(10_000 + i),
    });
  }
  return shells;
}

export function createSyntheticGateway(initialShells: ReadonlyArray<Record<string, unknown>>) {
  let cursor = 1;
  let currentShells = initialShells;
  const wakeCalls: Array<Record<string, unknown>> = [];

  const gateway = {
    setShells(next: ReadonlyArray<Record<string, unknown>>) {
      currentShells = next;
      cursor += 1;
    },
    getWakeCallCount() {
      return wakeCalls.length;
    },
    redeemPairingUrl: async () => {
      throw new Error("Unused in synthetic benchmark");
    },
    createScopedPairingCredential: async () => {
      throw new Error("Unused in synthetic benchmark");
    },
    revokeMachineSession: async () => true,
    pollShellDelta: async (environmentId: string) => ({
      environmentId,
      cursor,
      threads: environmentId === MASTER_ENV_ID ? currentShells : [],
      archivedThreads: [],
    }),
    readThreadDigest: async (environmentId: string, threadId: string) => ({
      environmentId,
      threadId,
      title: `Thread ${threadId}`,
      status: "completed",
      latestReply: `Synthetic digest reply for ${threadId}.`,
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readWorkerRuns: async (
      _environmentId: string,
      query: { threadId: string; through: string },
    ) => {
      const parsedOrd = Number(query.through.split("_").at(-1));
      const ordinal = Number.isSafeInteger(parsedOrd) && parsedOrd > 0 ? parsedOrd : 2;
      return [
        {
          runId: query.through,
          status: "completed" as const,
          ordinal,
          completedAt: detIso(20_000 + ordinal * 10),
          nativeStatus: "completed",
          latestReply: `Synthetic worker output for ${query.threadId} (${query.through}). Changes verified cleanly.`,
          replyTruncated: false,
          resultDigest: `r_${query.threadId}_${query.through}`,
          sourceDigest: `s_${query.threadId}_${query.through}`,
          captureState: "complete" as const,
          totalChars: 92,
        },
      ];
    },
    readThreadDiff: async () => ({
      repository: "echo/bench",
      fromBranch: "feat/bench",
      toBranch: "main",
      additions: 120,
      deletions: 30,
      files: [{ path: "src/module.ts", additions: 120, deletions: 30 }],
      patch: "+synthetic diff line\n".repeat(400),
      truncated: false,
    }),
    readPullRequest: async () => null,
    checkFileExists: async () => true,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      cwd: "/bench",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async () => ({}),
    sendMasterOrchestratorWake: async (input: Record<string, unknown>) => {
      wakeCalls.push(input);
      return {
        threadId: (input.orchestratorThreadId as string | null) ?? "thr_orch_root",
        runId: `orch_run_${wakeCalls.length}`,
      };
    },
  };
  return gateway;
}

/** Builds a realistic multi-turn native thread projection for nativeProjection benchmarks. */
export function buildSyntheticProjection(threadId: string, runCount: number, itemsPerRun: number) {
  const runs: Array<Record<string, unknown>> = [];
  const turnItems: Array<Record<string, unknown>> = [];
  const messages: Array<Record<string, unknown>> = [];
  const runtimeRequests: Array<Record<string, unknown>> = [];
  const subagents: Array<Record<string, unknown>> = [];
  const checkpoints: Array<Record<string, unknown>> = [];

  for (let s = 1; s <= 12; s++) {
    subagents.push({ id: `sub_${s}`, status: "completed", role: `worker-${s}` });
  }

  for (let r = 1; r <= runCount; r++) {
    const runId = `${threadId}_run_${r}`;
    const msgId = `msg_${r}`;
    runs.push({
      id: runId,
      threadId,
      ordinal: r,
      status: "completed",
      requestedAt: detIso(r * 60),
      completedAt: detIso(r * 60 + 30),
      userMessageId: r % 3 === 0 ? `msg_echo:cmd_${r}` : `msg_user_${r}`,
      checkpointId: `chkpt_${r}`,
      output:
        r % 4 === 0
          ? { value: { summary: `Structured output ${r}`, ok: true, count: r } }
          : undefined,
    });
    for (let j = 0; j < itemsPerRun; j++) {
      turnItems.push({
        id: `ti_${r}_${j}`,
        threadId,
        runId,
        type:
          j === itemsPerRun - 1 ? "assistant_message" : j % 3 === 0 ? "file_change" : "tool_call",
        phase: j === itemsPerRun - 1 ? "final_answer" : undefined,
        messageId: j === itemsPerRun - 1 ? msgId : undefined,
        fileName: j % 3 === 0 ? `packages/server/src/mod_${j}.ts` : undefined,
        additions: j % 3 === 0 ? 12 : undefined,
        deletions: j % 3 === 0 ? 4 : undefined,
        text:
          j === itemsPerRun - 1
            ? `Run ${r} completed successfully. Summary: updated ${j} steps, verified tests, no regressions observed in module pipeline.`
            : undefined,
      });
    }
    messages.push({
      id: msgId,
      threadId,
      runId,
      role: "assistant",
      phase: "final_answer",
      text: `Run ${r} completed successfully. Summary: verified tests and checked invariants.`,
    });
    checkpoints.push({
      id: `chkpt_${r}`,
      runId,
      files: [
        { path: `packages/server/src/file_${r}_a.ts`, additions: 24, deletions: 6 },
        { path: `packages/server/src/file_${r}_b.ts`, additions: 10, deletions: 2 },
      ],
    });
  }

  // Add pending requests + matching cards at the end of turnItems
  for (let p = 1; p <= 8; p++) {
    const reqId = `req_proj_${p}`;
    runtimeRequests.push({
      id: reqId,
      status: p <= 4 ? "pending" : "resolved",
      kind: p % 2 === 0 ? "command" : "user_input",
      nodeId: `sub_${p}`,
      responseCapability: { type: "resumable", supportsFeedback: true },
    });
    turnItems.push(
      p % 2 === 0
        ? {
            id: `ti_req_${p}`,
            threadId,
            runId: `${threadId}_run_${runCount}`,
            nodeId: `sub_${p}`,
            type: "approval_request",
            requestId: reqId,
            requestKind: "command",
            title: `Run test suite ${p}`,
            prompt: `Execute focused check ${p}`,
            command: `node --test suite_${p}.test.ts`,
            options: [
              { id: "accept", decision: "accept", label: "Approve" },
              { id: "decline", decision: "decline", label: "Reject" },
            ],
          }
        : {
            id: `ti_req_${p}`,
            threadId,
            runId: `${threadId}_run_${runCount}`,
            nodeId: `sub_${p}`,
            type: "user_input_request",
            requestId: reqId,
            questions: [
              {
                id: `q_${p}`,
                header: `Option ${p}`,
                question: `Choose target environment ${p}`,
                options: [
                  { label: "Staging", description: "Deploy to staging", value: "staging" },
                  { label: "Canary", description: "Deploy to canary", value: "canary" },
                ],
              },
            ],
          },
    );
  }

  return {
    thread: {
      id: threadId,
      projectId: "proj_0001",
      title: "Synthetic Multi-Turn Worker",
      branch: "feat/perf",
    },
    runs,
    turnItems,
    messages,
    runtimeRequests,
    subagents,
    checkpoints,
  };
}

export function buildSyntheticDiff(fileCount: number, linesPerFile: number): string {
  const parts: string[] = [];
  for (let f = 1; f <= fileCount; f++) {
    const filePath = `packages/server/src/module_${padId(f)}.ts`;
    parts.push(
      `diff --git a/${filePath} b/${filePath}`,
      `index 1111111..2222222 100644`,
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -1,${linesPerFile} +1,${linesPerFile} @@`,
    );
    for (let l = 1; l <= linesPerFile; l++) {
      if (l % 5 === 0) {
        parts.push(`-  const oldValue_${l} = computeLegacyMetric(input, ${l});`);
        parts.push(`+  const newValue_${l} = computeIndexedMetric(input, ${l});`);
      } else {
        parts.push(`   const unchangedLine_${l} = state.items[${l % 16}];`);
      }
    }
  }
  return parts.join("\n");
}

export function buildRedactionCorpus(): ReadonlyArray<string> {
  const cleanParagraph =
    "Implemented the deterministic scheduler pipeline and verified all workspace invariants across 500 spaces. " +
    "Refactored queue flushing, snapshot hydration, and board widget indexing with zero schema changes. " +
    "Latency dropped across median and p95 percentiles without altering permission checks or wire payloads.\n";
  const proseWithKeywords =
    "Updated the tokenizer parser and status code handling in the HTTP client. " +
    "The key configuration map validates every pin layout and code path cleanly. " +
    "See https://example.internal/docs/architecture for background notes on authorization flows.\n";
  const sensitiveLine =
    "Warning: leaked header Authorization: Bearer secret_bench_token_1234567890 and api_key=sk-1234567890abcdef123456 " +
    "plus postgres://admin:supersecret@db.internal:5432/app\n";
  return [
    "Fix layout alignment on Space board",
    "feat/server-perf-baseline",
    cleanParagraph.repeat(40),
    proseWithKeywords.repeat(40),
    cleanParagraph.repeat(20) + sensitiveLine + proseWithKeywords.repeat(20),
  ];
}

export function buildOversizedEvidenceBlocks() {
  const bigPatch = buildSyntheticDiff(30, 180);
  const bigMarkdown = "Detailed worker verification notes and benchmark summary output. ".repeat(
    3_500,
  );
  return [
    {
      kind: "note" as const,
      tone: "info" as const,
      title: "Overview",
      body: "Synthetic overview block that fits well inside the 256 KB cap.",
      provenance: { source: "orchestrator" as const, readAt: detIso(100) },
    },
    {
      kind: "change" as const,
      repository: "echo/bench",
      fromBranch: "feat/bench",
      toBranch: "main",
      additions: 1080,
      deletions: 1080,
      files: Array.from({ length: 30 }, (_, idx) => ({
        path: `packages/server/src/module_${padId(idx + 1)}.ts`,
        additions: 36,
        deletions: 36,
      })),
      patch: bigPatch,
      truncated: false,
      provenance: {
        source: "t3_diff" as const,
        environmentId: MASTER_ENV_ID,
        threadId: "thr_0001",
        readAt: detIso(100),
      },
    },
    {
      kind: "excerpt" as const,
      title: "Large excerpt",
      markdown: bigMarkdown,
      provenance: {
        source: "t3_thread" as const,
        environmentId: MASTER_ENV_ID,
        threadId: "thr_0001",
        readAt: detIso(100),
      },
    },
  ];
}
