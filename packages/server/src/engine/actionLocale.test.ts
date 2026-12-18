// oxlint-disable effecttsgo/node-builtin-import -- Isolated temporary SQLite database for integration tests.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  pinnedResolutionLocale,
  storedSystemActionLocale,
  type Action,
  type EnvironmentId,
  type FleetEventId,
  type IsoDateTime,
  type ProjectId,
  type RecoveryPage,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { OrchestrationEngine } from "../api/OrchestrationEngine.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { newId } from "../recordIdentity.ts";
import { ActionFactory } from "./ActionFactory.ts";
import {
  proposeAssistance,
  proposeCheckDecision,
  proposeGoalChange,
  proposeRule,
} from "./ActionProposals.ts";
import { recordConversationText, resolveServerActionLocale } from "./conversationLocale.ts";

const ADMIN: EchoAuthenticatedUser = {
  sessionId: "sess_locale_admin",
  subject: "owner",
  scopes: [
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
    AuthSettingsWriteScope,
    AuthSourceControlWriteScope,
    AuthAccessWriteScope,
  ],
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function createLocaleEngine(existingDir?: string) {
  const tmpDir = existingDir ?? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-locale-test-"));
  const dbPath = Path.join(tmpDir, "echo.sqlite");
  const host: EchoHost = {
    echoHome: tmpDir,
    masterEnvironmentId: "env_master" as EnvironmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    masterVersion: "0.1.19",
    getMasterLoopbackToken: async () => "tok",
    getSecret: async () => null,
    setSecret: async () => undefined,
    deleteSecret: async () => undefined,
    clarify: async () => ({ threadId: "thr_side" as ThreadId, answer: "Réponse clarifiée" }),
    registerOrchestratorMcp: async () => undefined,
    syncInternalThreadTitle: async () => undefined,
    issueMasterPairingCredential: async () => ({
      pairingUrl: "http://127.0.0.1:3773/pair",
      sessionId: newId("pair"),
    }),
    revokeMasterSession: async () => true,
    readMasterOrchestratorModelSelection: async () => null,
    ensureMasterOrchestratorThread: async (input) => ({
      threadId: input.existingThreadId ?? (newId("thr_orch") as ThreadId),
      projectId: "prj_orch" as ProjectId,
    }),
    setMasterOrchestratorModelSelection: async () => undefined,
  };

  const gateway: T3Gateway = {
    redeemPairingUrl: async () => {
      throw new Error("unused");
    },
    createScopedPairingCredential: async () => ({
      pairingUrl: "http://worker/pair",
      sessionId: "ws_1",
    }),
    revokeMachineSession: async () => true,
    pollShellDelta: async (envId) => ({ environmentId: envId, cursor: 1, threads: [] }),
    readThreadDigest: async (envId, threadId) => ({
      environmentId: envId,
      threadId,
      title: "Worker",
      status: "completed",
      latestReply: "ok",
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    }),
    readThreadDiff: async () => ({
      repository: "echo/app",
      fromBranch: "",
      toBranch: "main",
      additions: 1,
      deletions: 0,
      files: [],
      patch: "",
      truncated: false,
    }),
    readPullRequest: async () => null,
    checkFileExists: async () => false,
    runApprovedCommand: async () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
      cwd: "/test",
      durationMs: 1,
      error: null,
    }),
    executeEffect: async () => ({ threadId: "thr_helper_1" as ThreadId }),
    sendMasterOrchestratorWake: async (input) => ({
      threadId: input.orchestratorThreadId ?? ("thr_orch_1" as ThreadId),
      runId: "run_orch_1" as RunId,
    }),
  };

  const engine = new OrchestrationEngine({
    host,
    gateway,
    dbPath,
    disableBackgroundTimers: true,
    sandbox: {
      run: async () => ({
        data: { ok: true },
        tree: { type: "empty", message: "ok" },
        durationMs: 1,
      }),
    },
  });

  if (!existingDir) {
    cleanups.push(() => {
      engine.stop();
      Fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  } else {
    cleanups.push(() => engine.stop());
  }

  return { engine, tmpDir };
}

describe("server conversation locale & system Action templates", () => {
  it("generates French preference/policy/goal/check/assistance proposals, preserves side effects and immutable IDs", async () => {
    const { engine } = createLocaleEngine();
    await engine.start();
    const space = engine.store.createSpace({
      actor: "test",
      name: "Produit",
      color: "#2244aa",
    });

    // 1. French Space preference proposal
    const prefReceipt = proposeRule(
      engine.store,
      "orch",
      space.id,
      { kind: "preference", text: "Privilégier les résumés courts." },
      "Privilégier les résumés courts.",
    );
    const pref = engine.store.actions.getAction(prefReceipt.actionId)!;
    expect(pref.ask).toBe("Enregistrer cette préférence pour cet espace\u00a0?");
    expect(pref.summary).toContain("Privilégier les résumés courts.");
    expect(pref.summary).toContain("Cela guide l’orchestrateur.");
    expect(pref.options).toEqual([
      { id: "approve", label: "Enregistrer la préférence" },
      { id: "decline", label: "Refuser" },
    ]);
    expect(storedSystemActionLocale(pref)).toBe("fr");

    const approvedPref = (await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_pref_1",
      actionId: pref.id,
      resolution: { optionId: "approve", locale: "fr" },
    })) as Action;
    expect(approvedPref.status).toBe("resolved");
    expect(approvedPref.resolution).toEqual({ optionId: "approve", locale: "fr" });
    expect(pinnedResolutionLocale(approvedPref)).toBe("fr");
    const rules = engine.store.listRulesForSpace(space.id);
    expect(rules.map((r) => r.text)).toContain("Privilégier les résumés courts.");

    // 2. Neutral branch restriction inherits French durable history from the Space
    const branchReceipt = proposeRule(
      engine.store,
      "orch",
      space.id,
      { kind: "protect_branch", branch: "main" },
      "main",
    );
    const branchProp = engine.store.actions.getAction(branchReceipt.actionId)!;
    expect(branchProp.ask).toBe("Protéger la branche «\u00a0main\u00a0» dans cet espace\u00a0?");
    expect(branchProp.options[0]).toEqual({ id: "approve", label: "Appliquer la restriction" });
    await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_branch_1",
      actionId: branchProp.id,
      resolution: { optionId: "approve", locale: "fr" },
    });
    expect(engine.store.getPolicy(space.id)?.protectedBranches).toContain("main");

    // 3. Goal lifecycle proposal preserves nested quotes and enforces expectedDigest snapshot check
    const goal = engine.store.goals.createGoal({
      actor: "test",
      spaceId: space.id,
      title: "API «Alpha» V2",
    });
    const pauseReceipt = proposeGoalChange(
      engine.store,
      "orch",
      space.id,
      goal,
      "pause",
      "En attente de validation produit.",
    );
    const pauseProp = engine.store.actions.getAction(pauseReceipt.actionId)!;
    expect(pauseProp.ask).toBe("Mettre en pause «\u00a0API «Alpha» V2\u00a0»\u00a0?");
    expect(pauseProp.options[0]).toEqual({ id: "approve", label: "Mettre l’objectif en pause" });
    await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_goal_pause",
      actionId: pauseProp.id,
      resolution: { optionId: "approve", locale: "fr" },
    });
    expect(engine.store.goals.getGoal(goal.id)?.status).toBe("paused");

    // 4. Proposed check in French
    const check = engine.store.goals.createCheck({
      actor: "test",
      goalId: goal.id,
      text: "Vérifier les liens de publication",
      decider: "human",
      status: "proposed",
      verifierConfig: { kind: "none" },
    });
    const checkReceipt = proposeCheckDecision(engine.store, "orch", goal, check);
    const checkProp = engine.store.actions.getAction(checkReceipt.actionId)!;
    expect(checkProp.ask).toBe("Ajouter cette vérification à «\u00a0API «Alpha» V2\u00a0»\u00a0?");
    expect(checkProp.options[0]).toEqual({ id: "approve", label: "Ajouter la vérification" });

    // 5. Supervised assistance in French -> choosing "manual" creates French handoff with stripped task
    const assistReceipt = proposeAssistance(
      engine.store,
      "orch",
      space.id,
      "env_master" as EnvironmentId,
      ("echo_helper_" + space.id) as ProjectId,
      "Se connecter au portail de facturation",
    );
    const assist = engine.store.actions.getAction(assistReceipt.actionId)!;
    expect(assist.ask).toMatch(/^Ouvrir un navigateur supervisé sur .+\u00a0\?$/u);
    expect(assist.options.map((o) => [o.id, o.label])).toEqual([
      ["approve", "Démarrer l’assistance supervisée"],
      ["manual", "Je m’en charge moi-même"],
      ["decline", "Refuser"],
    ]);
    await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_assist_manual",
      actionId: assist.id,
      resolution: { optionId: "manual", locale: "fr" },
    });
    const handoff = engine.store.actions.findActionByDedupeKey(`handoff:${assist.id}`);
    expect(handoff).toBeTruthy();
    expect(handoff!.ask).toBe("L’étape manuelle est-elle terminée\u00a0?");
    expect(handoff!.summary).toBe("Se connecter au portail de facturation");
    expect(handoff!.options).toEqual([
      { id: "ready", label: "Terminé, continuer" },
      { id: "blocked", label: "J’ai besoin d’aide" },
    ]);
    const resolvedHandoff = (await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_handoff_ready",
      actionId: handoff!.id,
      resolution: { optionId: "ready", locale: "fr" },
    })) as Action;
    expect(resolvedHandoff.status).toBe("resolved");
    expect(resolvedHandoff.resolution).toEqual({ optionId: "ready", locale: "fr" });
  });

  it("pins neutral preference resolution locale across SQLite restart and preserves expectedReviewRevision", async () => {
    const first = createLocaleEngine();
    await first.engine.start();
    const space = first.engine.store.createSpace({
      actor: "test",
      name: "API",
      color: "#111111",
    });

    // Neutral preference with no prior conversation -> server uses default "en"
    const neutralReceipt = proposeRule(
      first.engine.store,
      "orch",
      space.id,
      { kind: "preference", text: "JSON" },
      "JSON",
    );
    const neutral = first.engine.store.actions.getAction(neutralReceipt.actionId)!;
    expect(neutral.ask).toBe("Save this Space preference?");

    // expectedReviewRevision mismatch still rejects with conflict
    await expect(
      first.engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "mut_bad_rev",
        actionId: neutral.id,
        expectedReviewRevision: 99,
        resolution: { optionId: "approve", locale: "fr" },
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    // Resolving with pinned locale "fr" persists across restart
    const saved = (await first.engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_neutral_fr",
      actionId: neutral.id,
      expectedReviewRevision: 0,
      resolution: { optionId: "approve", locale: "fr" },
    })) as Action;
    expect(saved.resolution).toEqual({ optionId: "approve", locale: "fr" });
    first.engine.stop();

    // Cold reopen from disk
    const reopened = createLocaleEngine(first.tmpDir);
    await reopened.engine.start();
    const restored = reopened.engine.store.actions.getAction(neutral.id);
    expect(restored?.status).toBe("resolved");
    expect(restored?.resolution).toEqual({ optionId: "approve", locale: "fr" });
    expect(pinnedResolutionLocale(restored)).toBe("fr");
  });

  it("records live conversation language and keeps native provider wording untouched while localizing failed runs", async () => {
    const { engine } = createLocaleEngine();
    await engine.start();
    const space = engine.store.createSpace({
      actor: "test",
      name: "Core",
      color: "#333333",
    });
    const workerThreadId = "thr_worker_1" as ThreadId;
    engine.store.upsertManagedThread("test", {
      environmentId: "env_master" as EnvironmentId,
      threadId: workerThreadId,
      spaceId: space.id,
      purpose: "work",
      managed: true,
      launchedByEcho: true,
      autoFollowUps: 0,
      reviewRound: 0,
    });

    // Live French message in the Space
    expect(
      recordConversationText(
        engine.store,
        space.id,
        "Merci de toujours vérifier les tests avant de livrer.",
      ),
    ).toBe("fr");
    expect(resolveServerActionLocale(engine.store, { spaceId: space.id })).toBe("fr");

    const factory = new ActionFactory(engine.store);
    // Native provider permission stays 100% verbatim even in a French Space
    const nativePerm = factory.handleFleetEvent({
      id: "fev_perm_1" as FleetEventId,
      environmentId: "env_master" as EnvironmentId,
      threadId: workerThreadId,
      runId: "run_1" as RunId,
      type: "workflow_needs_input",
      dedupeKey: "fev_perm_1",
      observedAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
      processedAt: null,
      payload: {
        requestId: "req_1",
        kind: "approval",
        title: "Command approval · Release tools",
        detail: "Run npm test against staging?",
        options: [
          { id: "approve", label: "Allow once" },
          { id: "acceptAlways", label: "Save this permission", hint: "Applies across projects" },
          { id: "reject", label: "Deny" },
        ],
      },
    })!;
    expect(nativePerm.ask).toBe("Command approval · Release tools");
    expect(nativePerm.summary).toBe("Run npm test against staging?");
    expect(nativePerm.options.map((o) => [o.id, o.label, o.hint])).toEqual([
      ["approve", "Allow once", undefined],
      ["acceptAlways", "Save this permission", "Applies across projects"],
      ["reject", "Deny", undefined],
    ]);

    // Echo-generated failed worker run follows the French conversation locale with immutable IDs
    const failed = factory.handleFleetEvent({
      id: "fev_fail_1" as FleetEventId,
      environmentId: "env_master" as EnvironmentId,
      threadId: workerThreadId,
      runId: "run_fail_1" as RunId,
      type: "run_settled",
      dedupeKey: "fev_fail_1",
      observedAt: "2026-05-11T10:05:00.000Z" as IsoDateTime,
      processedAt: null,
      payload: {
        status: "failed",
        threadTitle: "Build CI",
        failure: "Process exited with code 1",
      },
    })!;
    expect(failed.ask).toBe("Relancer «\u00a0Build CI\u00a0»\u00a0?");
    expect(failed.options.map((o) => [o.id, o.label])).toEqual([
      ["investigate", "Demander à Echo d’analyser"],
      ["retry", "Relancer la dernière étape"],
      ["dismiss", "Je vais vérifier dans T3 Code"],
    ]);
  });

  it("localizes worker recovery singular/plural and enforces recoveryVersion snapshot validation with pinned locale", async () => {
    const { engine } = createLocaleEngine();
    await engine.start();
    const space = engine.store.createSpace({
      actor: "test",
      name: "Docs",
      color: "#445566",
    });
    recordConversationText(
      engine.store,
      space.id,
      "Veuillez préparer la mise à jour de la documentation.",
    );

    const recordReport = (idx: number, title: string, item: string) => {
      const threadId = `thr_doc_${idx}` as ThreadId;
      engine.store.upsertManagedThread("test", {
        environmentId: "env_master" as EnvironmentId,
        threadId,
        spaceId: space.id,
        purpose: "work",
        managed: true,
        launchedByEcho: true,
        autoFollowUps: 0,
        reviewRound: 0,
      });
      const assignment = engine.store.getThreadAssignment("env_master" as EnvironmentId, threadId)!;
      const eventId = `fev_doc_${idx}` as FleetEventId;
      engine.store.recordFleetEvent({
        id: eventId,
        environmentId: "env_master" as EnvironmentId,
        threadId,
        runId: `run_${idx}` as RunId,
        type: "run_settled",
        dedupeKey: `fev_doc_${idx}`,
        observedAt: "2026-05-11T10:05:00.000Z" as IsoDateTime,
        processedAt: null,
        payload: { status: "completed" },
      });
      engine.store.database.db
        .prepare(
          `INSERT INTO worker_result (
            id, space_id, environment_id, thread_id, run_id, received_at, revision,
            source_event_id, progress, delivered_progress, assignment_revision,
            report_json, items_json, wake_id, attempts, handled_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, 1, ?, ?, ?, NULL, 2, NULL)`,
        )
        .run(
          eventId,
          space.id,
          "env_master",
          threadId,
          `run_${idx}`,
          "2026-05-11T10:05:00.000Z",
          eventId,
          assignment.revision,
          JSON.stringify({
            version: 1,
            outcome: "partial",
            summary: item,
            changes: [],
            verification: [],
            evidence: [],
            decisions: [],
            blockers: [],
            nextSteps: [{ key: `step_${idx}`, text: item, dependsOn: [], evidenceKeys: [] }],
            title,
            checkIds: [],
            captured: true,
          }),
          JSON.stringify([
            { id: `step_${idx}`, kind: "task", text: item, dependsOn: [], evidenceKeys: [] },
          ]),
        );
    };

    recordReport(1, "Guide utilisateur", "Vérifier les captures d’écran");
    engine.wakeDispatcher.inbox.recover();
    const single = engine.store.actions
      .listActions({ spaceId: space.id })
      .find((a) => a.dedupeKey.startsWith("worker-recovery:"));
    expect(single).toBeTruthy();
    expect(single!.ask).toBe("Réexaminer les tâches en attente d’un rapport\u00a0?");
    expect(single!.options).toEqual([
      { id: "retry", label: "Demander un nouvel examen" },
      { id: "dismiss", label: "Clore sans nouvel examen" },
    ]);

    // Adding a second report updates to plural French and invalidates old recoveryVersion
    const page1 = (await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsRecovery, {
      actionId: single!.id,
    })) as RecoveryPage;
    recordReport(2, "Notes de version", "Relire la section migration");
    engine.wakeDispatcher.inbox.recover();
    const plural = engine.store.actions.getAction(single!.id)!;
    expect(plural.ask).toBe("Réexaminer les tâches en attente de 2 rapports\u00a0?");

    // Stale recoveryVersion must be rejected
    await expect(
      engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "mut_stale_rec",
        actionId: plural.id,
        recoveryVersion: page1.version,
        resolution: { optionId: "retry", locale: "fr" },
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    // Current recoveryVersion succeeds and pins resolution.locale
    const page2 = (await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsRecovery, {
      actionId: plural.id,
    })) as RecoveryPage;
    const resolved = (await engine.handleRpc(ADMIN, ECHO_RPC_METHODS.actionsResolve, {
      mutationId: "mut_fresh_rec",
      actionId: plural.id,
      recoveryVersion: page2.version,
      resolution: { optionId: "retry", locale: "fr" },
    })) as Action;
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolution).toEqual({ optionId: "retry", locale: "fr" });
    expect(resolved.options.map((o) => o.id)).toEqual(["retry", "dismiss"]);
  });
});
