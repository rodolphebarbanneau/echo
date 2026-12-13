// oxlint-disable effecttsgo/global-timers -- Short foreground deadline for a durable operation.
import type { EffectId, SpaceId, WakeId } from "@echo/contracts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { newId, sha256Hex, type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { redactCredentials } from "../redaction.ts";
import { nowIso } from "../time.ts";

export async function boundedWorkerRead<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error("Worker evidence timed out. Use the saved report or defer verification."),
            ),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const operations = new Set([
  "echo_launch_thread",
  "echo_send_message",
  "echo_archive_thread",
  "echo_answer_input",
  "echo_publish_branch",
  "echo_merge_pr",
  "echo_open_pr",
]);
export const isWorkerOperation = (name: string) => operations.has(name);

// The operation and effect use the same opaque ID. No provider token or copy of
// the prompt is stored here. Only a committed effect can be replayed after a crash.
export class WorkerOperations {
  private readonly store: OrchestrationStore;
  private readonly dispatcher: WakeDispatcher;
  constructor(store: OrchestrationStore, dispatcher: WakeDispatcher) {
    this.store = store;
    this.dispatcher = dispatcher;
  }

  private finish(
    spaceId: SpaceId,
    id: string,
    tool: string,
    state: string,
    result: unknown,
    notify: boolean,
  ) {
    if (!this.store.database.db.isOpen) return;
    this.store.atomic(() => {
      const finished = this.store.database.db
        .prepare(
          `UPDATE worker_operation SET state=?,response_json=?,finished_at=? WHERE id=? AND finished_at IS NULL`,
        )
        .run(
          state,
          JSON.stringify(result, (_, value: unknown) =>
            typeof value === "string" ? redactCredentials(value) : value,
          ),
          nowIso(),
          id,
        );
      if (finished.changes && notify)
        this.dispatcher.enqueueWake({
          spaceId,
          reason:
            "Worker operation " +
            tool +
            " " +
            state +
            ". Inspect echo_read_operation with operationId " +
            id +
            ". Do not duplicate work.",
        });
    });
  }

  recover() {
    const rows = this.store.database.db
      .prepare(`SELECT o.id,o.tool,o.space_id,o.state,e.status,e.action_id,e.gate_reason
      FROM worker_operation o LEFT JOIN effect_row e ON e.id=o.effect_id WHERE o.finished_at IS NULL`)
      .all();
    for (const row of rows) {
      const state =
        row.state === "unknown"
          ? "unknown"
          : row.status === "done"
            ? "executed"
            : row.status === "planned" && row.action_id
              ? "needs_approval"
              : "interrupted";
      this.finish(
        row.space_id as SpaceId,
        String(row.id),
        String(row.tool),
        state,
        {
          outcome: state,
          effectId: row.id,
          actionId: row.action_id,
          reason:
            state === "unknown"
              ? "The machine may already have accepted this command. Inspect the original target before doing anything else. Do not retry automatically."
              : (row.gate_reason ??
                "No command was authorized. Review the request and retry if appropriate."),
        },
        true,
      );
    }
  }

  async run(
    spaceId: SpaceId,
    tool: string,
    key: string,
    wakeId: WakeId | null,
    execute: (id: EffectId) => Promise<unknown>,
    digest?: string,
    resolveSource?: () => {
      resultId: string;
      itemId: string;
      ownerRevision: number;
      runId: string;
    },
  ) {
    const id = (
      key ? "eff_" + sha256Hex(JSON.stringify([spaceId, tool, key])) : newId("eff")
    ) as EffectId;
    const db = this.store.database.db;
    const receipt = {
      outcome: "queued",
      operationId: id,
      effectId: id,
      reason: "Execution is pending. Return now. Echo will report the outcome.",
    };
    const existing = db
      .prepare(
        "SELECT request_digest,response_json FROM worker_operation WHERE id=? AND space_id=?",
      )
      .get(id, spaceId);
    if (existing && existing.request_digest && existing.request_digest !== digest)
      throw new Error("This idempotency key was already used for a different request.");
    if (existing)
      return existing.response_json ? JSON.parse(String(existing.response_json)) : receipt;
    const source = resolveSource?.();
    if (source) {
      const other = db
        .prepare(`SELECT id FROM worker_operation
       WHERE result_id=? AND item_id=? AND space_id=? AND owner_revision=?
        AND state NOT IN ('failed','refused','worker_failed') LIMIT 1`)
        .get(source.resultId, source.itemId, spaceId, source.ownerRevision);
      if (other)
        throw new Error(
          "This task already has an operation. Check echo_read_operation with operationId " +
            String(other.id) +
            ".",
        );
    }
    db.prepare(
      `INSERT INTO worker_operation(id,space_id,tool,wake_id,created_at,effect_id,state,request_digest,result_id,item_id,owner_revision,prior_run_id)
       VALUES(?,?,?,?,?,?,'running',?,?,?,?,?)`,
    ).run(
      id,
      spaceId,
      tool,
      wakeId,
      nowIso(),
      id,
      digest ?? null,
      source?.resultId ?? null,
      source?.itemId ?? null,
      source?.ownerRevision ?? null,
      source?.runId ?? null,
    );
    let detached = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = Promise.resolve()
      .then(() => execute(id))
      .then(
        (result) => {
          const state = String((result as { outcome?: string }).outcome ?? "finished");
          this.finish(spaceId, id, tool, state, result, detached);
          return result;
        },
        (error: unknown) => {
          if (!db.isOpen) return receipt;
          if (!detached && !db.prepare("SELECT id FROM effect_row WHERE id=?").get(id)) {
            this.finish(
              spaceId,
              id,
              tool,
              "failed",
              { outcome: "failed", reason: "The command was not authorized." },
              false,
            );
            throw error;
          }
          this.finish(
            spaceId,
            id,
            tool,
            "failed",
            {
              outcome: "failed",
              reason: error instanceof Error ? error.message : "Worker dispatch failed.",
            },
            detached,
          );
          if (!detached) throw error;
          return receipt;
        },
      );
    try {
      return await Promise.race([
        work,
        new Promise<typeof receipt>((resolve) => {
          timer = setTimeout(() => {
            detached = true;
            resolve(receipt);
          }, 150);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
