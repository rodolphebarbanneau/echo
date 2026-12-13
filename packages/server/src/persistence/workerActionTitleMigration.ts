import type { DatabaseSync } from "node:sqlite";
import { scopedThreadIdentityKey, workerThreadTitle } from "@echo/contracts";
import {
  archiveWorkerTitle,
  failedWorkerSummary,
  failedWorkerTitle,
  reviewWorkerTitle,
  workerActionTitle,
} from "../engine/actionTitles.ts";
import type { EchoMigration } from "./migrations.ts";

type OldAction = {
  id: string;
  source: string;
  source_ref: string;
  dedupe_key: string;
  kind: string;
  thread_id: string | null;
  environment_id: string;
  created_at: string;
  ask: string;
  summary: string;
  effect_kind: string | null;
  effect_title: string | null;
  purpose: string | null;
  pr: number | null;
  target: string | null;
};

function repair(
  row: OldAction,
  name: () => string | null,
): { ask: string; summary?: string } | null {
  const { ask, summary, thread_id: id, dedupe_key: key, source_ref: ref } = row;
  if (row.source === "engine" && id) {
    const scope = scopedThreadIdentityKey(row.environment_id, id);
    if (row.kind === "failed" && key === `failed:${scope}:${ref}`) {
      const match = /^Thread "(.*)" failed(: retry or inspect\?)?$/su.exec(ask);
      if (!match || summary !== `Run ${ref} ended in a failed state on "${match[1]}".`) return null;
      const canRetry = Boolean(match[2]);
      return {
        ask: failedWorkerTitle(workerThreadTitle(match[1], id) ?? name(), canRetry),
        summary: failedWorkerSummary(canRetry),
      };
    }
    const round = /^review:([\s\S]+):r(\d+)$/u.exec(ref);
    if (
      row.kind === "review" &&
      round?.[1] === id &&
      key === `review:${scope}:r${round[2]}` &&
      ask ===
        `Review changes from ${id} (${round[2]} automated review round${round[2] === "1" ? "" : "s"})`
    ) {
      return { ask: reviewWorkerTitle(name()) };
    }
    return null;
  }

  if (row.source !== "orchestrator") return null;

  // Undo reopens an automatic receipt and clears resolved_by. Its identity stays intact.
  const handled = key === `handled:${ref}`;
  if (!handled && !key.startsWith("effect:")) return null;
  if (id && row.effect_kind === "send_message") {
    if (ask === `Send follow-up message to thread ${id}?`) {
      return { ask: workerActionTitle(row.effect_kind, name(), handled) };
    }
    const round = /^Send review round (\d+) findings to worker\?$/u.exec(ask)?.[1];
    if (
      handled &&
      round &&
      summary === `Review round ${round} reported issues to fix before landing.`
    ) {
      return { ask: `Sent round ${round} review findings to the worker` };
    }
  }
  if (id && row.effect_kind === "answer_request" && ask === `Answer worker question on ${id}`) {
    return { ask: workerActionTitle(row.effect_kind, name(), handled) };
  }
  if (id && row.effect_kind === "settle_thread" && ask === `Archive “${id}”?`) {
    return { ask: archiveWorkerTitle(name()) };
  }
  if (
    handled &&
    row.effect_kind === "merge_pr" &&
    row.pr &&
    row.target &&
    ask === `Merge PR #${row.pr} into ${row.target}?`
  ) {
    return { ask: `Merged PR #${row.pr} into ${row.target}` };
  }
  if (row.effect_kind === "launch_thread" && row.purpose === "review") {
    const round = /^Start review round (\d+)\?$/u.exec(ask)?.[1];
    const parts =
      /^(Automated review round (\d+) of \d+) for (.+)\.(\n\nPolicy gate: [\s\S]*)?$/u.exec(
        summary,
      );
    if (
      round &&
      parts &&
      parts[2] === round &&
      row.effect_title === `Review round ${round} for ${parts[3]}`
    ) {
      return { ask, summary: `${parts[1]}.${parts[4] ?? ""}` };
    }
  }
  return null;
}

function migrateDocuments(db: DatabaseSync) {
  const candidates = db
    .prepare(`
    SELECT id, source, source_ref, dedupe_key, kind, environment_id, thread_id, created_at, ask, summary,
           effect_json ->> 'kind' AS effect_kind, effect_json ->> 'title' AS effect_title,
           effect_json ->> 'purpose' AS purpose, effect_json ->> 'pullRequestNumber' AS pr,
           effect_json ->> 'targetBranch' AS target FROM action
    WHERE environment_id IS NOT NULL AND source_ref IS NOT NULL AND (
      (source = 'orchestrator' AND (dedupe_key GLOB 'effect:*' OR dedupe_key = 'handled:' || source_ref)
        AND (ask = 'Send follow-up message to thread ' || thread_id || '?'
          OR ask = 'Answer worker question on ' || thread_id OR ask = 'Archive “' || thread_id || '”?'
          OR ask GLOB 'Send review round * findings to worker?' OR ask GLOB 'Merge PR #* into *'
          OR ask GLOB 'Start review round *')
        AND CASE WHEN json_valid(effect_json) THEN
          effect_json ->> 'environmentId' = environment_id AND effect_json ->> 'threadId' IS thread_id
        END)
      OR (source = 'engine' AND effect_json IS NULL AND (
        (kind = 'failed' AND ask GLOB 'Thread "*" failed*')
        OR (kind = 'review' AND instr(ask, 'Review changes from ' || thread_id || ' (') = 1)
      ))
    )
  `)
    .all() as OldAction[];
  if (!candidates.length) {
    db.exec("DROP TABLE repaired_actions");
    return;
  }

  // Only observations from this machine at the time of the Action can identify
  // its worker. A later name may belong to another Space after a transfer.
  db.exec(
    `CREATE INDEX migration13_events ON fleet_event(environment_id, thread_id, observed_at DESC);`,
  );
  const names = db.prepare(`
    SELECT json_extract(payload_json, '$.threadTitle') AS title FROM fleet_event
    WHERE environment_id = ? AND thread_id = ? AND observed_at <= ?
      AND json_valid(payload_json) AND json_type(payload_json, '$.threadTitle') = 'text'
    ORDER BY observed_at DESC, rowid DESC
  `);
  const update = db.prepare("UPDATE action SET ask = ?, summary = ? WHERE id = ?");
  const remember = db.prepare("INSERT INTO repaired_actions VALUES (?, ?)");
  for (const row of candidates) {
    const next = repair(row, () => {
      for (const event of names.iterate(row.environment_id, row.thread_id, row.created_at)) {
        const name = workerThreadTitle(String(event.title), row.thread_id);
        if (name) return name;
      }
      return null;
    });
    if (next) {
      update.run(next.ask, next.summary ?? row.summary, row.id);
      remember.run(row.id, row.ask);
    }
  }
  db.exec(`
    DROP INDEX migration13_events;
    UPDATE schema_meta SET value = CAST(value AS INTEGER) + 1
      WHERE key = 'revision' AND EXISTS (SELECT 1 FROM repaired_actions);
    -- Keep idempotency receipts so a retried mutation cannot rerun an effect.
    UPDATE client_mutation SET response_json = 'null'
      WHERE method GLOB 'echo.actions.*' AND json_valid(response_json)
        AND json_extract(response_json, '$.id') IN (SELECT id FROM repaired_actions);
    DELETE FROM widget_snapshot WHERE EXISTS (SELECT 1 FROM repaired_actions) AND (
      (json_valid(data_json) AND EXISTS (
        SELECT 1 FROM json_tree(data_json) WHERE atom IN (SELECT old_ask FROM repaired_actions)
      )) OR
      (json_valid(tree_json) AND EXISTS (
        SELECT 1 FROM json_tree(tree_json) WHERE atom IN (SELECT old_ask FROM repaired_actions)
      ))
    );
    DROP TABLE repaired_actions;
  `);
}

export const workerActionTitleMigration: EchoMigration = {
  version: 13,
  name: "013_worker_action_titles",
  sql: "CREATE TEMP TABLE repaired_actions (id TEXT PRIMARY KEY, old_ask TEXT);",
  migrateDocuments,
};
