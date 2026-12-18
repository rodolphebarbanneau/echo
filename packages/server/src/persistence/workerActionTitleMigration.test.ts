// oxlint-disable effecttsgo/node-builtin-import -- isolated database upgrade fixture.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scopedThreadIdentityKey } from "@echo/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ECHO_MIGRATIONS } from "./migrations.ts";
import { OrchestrationDatabase } from "./OrchestrationDatabase.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

const threadId = "thread:project:0d474c3e-1791-42ae-87c9-aa643b48a3dc:child:1";
const worker = { environmentId: "master", threadId };
const followUp = `Send follow-up message to thread ${threadId}?`;
const message = { kind: "send_message", ...worker, message: "Verify the release" };
const ask = (db: DatabaseSync, id: string) =>
  db.prepare("SELECT * FROM action WHERE id = ?").get(id);

function fixture() {
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-action-title-"));
  cleanup.push(() => Fs.rmSync(dir, { recursive: true, force: true }));
  const file = Path.join(dir, "echo.sqlite");
  const old = new DatabaseSync(file);
  cleanup.push(() => {
    if (old.isOpen) old.close();
  });
  for (const migration of ECHO_MIGRATIONS.filter((m) => m.version <= 12)) {
    old.exec(migration.sql);
    migration.migrateDocuments?.(old);
  }
  old.exec("INSERT INTO schema_meta VALUES ('schema_version','12'), ('revision','40')");
  const insert = old.prepare(`
    INSERT INTO action (id,source,source_ref,dedupe_key,kind,environment_id,thread_id,ask,
      summary,effect_json,payload_digest,options_json,undo_json,created_at,created_revision)
    VALUES (?,?,?,?,?,'master',?,?,?,?,'digest','[{"id":"approve"}]','{"description":"Undo"}',
      '2026-12-10',34)`);
  function seed(
    id: string,
    title: string,
    effect: object | null,
    fields: {
      key?: string;
      kind?: string;
      summary?: string;
      unscoped?: boolean;
    } = {},
  ) {
    insert.run(
      id,
      effect ? "orchestrator" : "engine",
      id,
      fields.key ?? `effect:space:${id}`,
      fields.kind ?? "approval",
      fields.unscoped ? null : threadId,
      title,
      fields.summary ?? "User content",
      effect ? JSON.stringify(effect) : null,
    );
  }
  const open = () => {
    if (old.isOpen) old.close();
    const upgraded = new OrchestrationDatabase(file);
    cleanup.push(() => upgraded.close());
    return upgraded;
  };
  return { old, seed, open };
}

describe("Worker Action title upgrade", () => {
  it("uses the last known scoped name, preserves re-opened receipts and refreshes only affected caches", () => {
    const { old, seed, open } = fixture();
    const event = old.prepare(`INSERT INTO fleet_event
      (id,environment_id,thread_id,type,payload_json,dedupe_key,observed_at)
      VALUES (?,?,?,'run_settled',?,?,'2026-12-' || ?)`);
    for (const [day, env, title] of [
      ["02", "master", "Old title"],
      ["04", "master", "Réparer le déploiement"],
      ["05", "master", threadId],
      ["09", "remote", "Other machine"],
      ["11", "master", "Renamed after moving"],
    ] as const) {
      event.run(day, env, threadId, JSON.stringify({ threadTitle: title }), day, day);
    }
    seed("receipt", followUp, message, { key: "handled:receipt", kind: "input" });
    seed("pending", followUp, message);
    seed("answer", `Answer worker question on ${threadId}`, {
      kind: "answer_request",
      ...worker,
      requestId: "req",
      source: "t3_request",
      text: "Yes",
    });
    seed("archive", `Archive “${threadId}”?`, {
      kind: "settle_thread",
      ...worker,
      expectedLatestRunId: "run",
    });
    old.exec(`
      INSERT INTO client_mutation VALUES ('changed','echo.actions.reopen','{"id":"receipt"}','now'),
        ('unrelated','echo.actions.resolve','{"id":"elsewhere"}','now');
      INSERT INTO widget (id,kind,slug,manifest_digest,code_digest,updated_at)
        VALUES ('widget','custom','board','hash','hash','now');
      INSERT INTO widget_snapshot (widget_id,size,tree_json,refreshed_at)
        VALUES ('widget','s','{"title":"${followUp}"}','now'),('widget','l','{"title":"Keep"}','now');
    `);
    const before = ask(old, "receipt");
    const result = open();
    expect(result.getRevision()).toBe(41);
    expect(ask(result.db, "receipt")).toEqual({
      ...before,
      review_revision: 0,
      conversation_locale: null,
      ask: "Sent a follow-up to “Réparer le déploiement”",
    });
    expect(ask(result.db, "pending")?.ask).toBe("Send a follow-up to “Réparer le déploiement”?");
    expect(ask(result.db, "answer")?.ask).toBe("Answer a question in “Réparer le déploiement”?");
    expect(ask(result.db, "archive")?.ask).toBe("Archive “Réparer le déploiement”?");
    expect(
      result.db.prepare("SELECT response_json FROM client_mutation ORDER BY mutation_id").all(),
    ).toEqual([{ response_json: "null" }, { response_json: '{"id":"elsewhere"}' }]);
    expect(result.db.prepare("SELECT size FROM widget_snapshot").all()).toEqual([{ size: "l" }]);
    expect(result.db.prepare("SELECT count(*) AS n FROM fleet_event").get()?.n).toBe(5);
    result.close();
    expect(open().getRevision()).toBe(41);
  });

  it("handles absent thread names, failed runs, reviews and handled merges without altering payloads", () => {
    const { seed, open } = fixture();
    const scope = scopedThreadIdentityKey("master", threadId);
    seed("sent", followUp, message, { key: "handled:sent", kind: "input" });
    seed("run", `Thread "${threadId}" failed: retry or inspect?`, null, {
      key: `failed:${scope}:run`,
      kind: "failed",
      summary: `Run run ended in a failed state on "${threadId}".`,
    });
    const review = `review:${threadId}:r2`;
    seed(review, `Review changes from ${threadId} (2 automated review rounds)`, null, {
      key: `review:${scope}:r2`,
      kind: "review",
    });
    const launch = {
      kind: "launch_thread",
      purpose: "review",
      environmentId: "master",
      title: `Review round 1 for ${threadId}`,
      prompt: `Inspect ${threadId}`,
      projectId: "project",
    };
    seed("launch", "Start review round 1?", launch, {
      unscoped: true,
      summary: `Automated review round 1 of 3 for ${threadId}.\n\nPolicy gate: Ask first.`,
    });
    seed("findings", "Send review round 2 findings to worker?", message, {
      key: "handled:findings",
      kind: "input",
      summary: "Review round 2 reported issues to fix before landing.",
    });
    seed(
      "merge",
      "Merge PR #12 into main?",
      { kind: "merge_pr", environmentId: "master", pullRequestNumber: 12, targetBranch: "main" },
      { key: "handled:merge", kind: "review", unscoped: true },
    );
    const { db } = open();
    expect(ask(db, "sent")?.ask).toBe("Sent a follow-up to the worker");
    expect(ask(db, "run")).toMatchObject({
      ask: "Retry the worker?",
      summary: expect.not.stringContaining(threadId),
    });
    expect(ask(db, review)?.ask).toBe("Review worker changes");
    expect(ask(db, "launch")).toMatchObject({
      effect_json: JSON.stringify(launch),
      summary: "Automated review round 1 of 3.\n\nPolicy gate: Ask first.",
    });
    expect(ask(db, "findings")?.ask).toBe("Sent round 2 review findings to the worker");
    expect(ask(db, "merge")?.ask).toBe("Merged PR #12 into main");
  });

  it("preserves authored prompts, similar text and mismatched effects without bumping revision", () => {
    const { old, seed, open } = fixture();
    seed("custom", followUp, message, { key: "orch:space:key" });
    seed("similar", `${followUp} Please check first.`, message);
    seed("foreign", followUp, { ...message, environmentId: "remote" });
    seed("other", followUp, { ...message, threadId: "elsewhere" });
    seed("primitive", followUp, message);
    seed("invalid", followUp, message);
    old.exec(`
      UPDATE action SET effect_json = 'false' WHERE id = 'primitive';
      UPDATE action SET effect_json = '{' WHERE id = 'invalid';
    `);
    const before = old.prepare("SELECT * FROM action ORDER BY id").all();
    const result = open();
    expect(result.getRevision()).toBe(40);
    expect(result.db.prepare("SELECT * FROM action ORDER BY id").all()).toEqual(
      before.map((row) => ({ ...row, review_revision: 0, conversation_locale: null })),
    );
  });
});
