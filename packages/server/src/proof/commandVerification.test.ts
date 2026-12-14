import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { CheckVerifier, computeCommandApprovalDigest } from "./CheckVerifier.ts";
import { runCommandVerifier } from "./runCommandVerifier.ts";

const target = {
  kind: "command",
  environmentId: "env_master" as EnvironmentId,
  projectId: "native" as ProjectId,
  timeoutMs: 10_000,
} as const;
const direct = { ...target, mode: "exec", executable: process.execPath } as const;

describe("command checks", () => {
  it("preserves literal arguments, including quotes, empty strings, and shell operators", async () => {
    const values = [
      '.closed or error("still open")',
      "",
      "✓",
      "a & b",
      "a|b",
      "C:\\dir with spaces\\",
    ];
    const config = {
      ...direct,
      args: ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", ...values],
    };
    const result = await runCommandVerifier(config, process.cwd());
    expect(result).toMatchObject({ exitCode: 0, error: null, stdout: JSON.stringify(values) });
    expect(computeCommandApprovalDigest(config)).not.toBe(
      computeCommandApprovalDigest({ ...config, args: [...config.args, ""] }),
    );
  });

  it("drains verbose output while retaining bounded, redacted failure details", async () => {
    const result = await runCommandVerifier(
      {
        ...direct,
        args: [
          "-e",
          "process.stderr.write('token=abc');process.stdout.write('a'.repeat(2**21));process.exitCode=17",
        ],
      },
      process.cwd(),
    );
    expect(result).toMatchObject({ exitCode: 17, error: null, stderr: "token=[redacted]" });
    expect(result.stdout).toMatch(/truncated/u);
    expect(result.stdout.length).toBeLessThan(4200);
  });

  it("distinguishes launch errors and timeouts from real exit codes", async () => {
    const cwd = process.cwd();
    expect(
      await runCommandVerifier({ ...direct, executable: "echo-missing-binary-73", args: [] }, cwd),
    ).toMatchObject({ cwd, exitCode: null, error: expect.stringMatching(/ENOENT/u) });
    expect(
      await runCommandVerifier(
        {
          ...direct,
          args: ["-e", "setTimeout(() => {}, 3500)"],
          timeoutMs: 1000,
        },
        cwd,
      ),
    ).toMatchObject({ cwd, exitCode: null, error: expect.stringMatching(/Timed out/u) });
  });

  it("persists actual exit codes from quoted shell commands, including unmet checks", async () => {
    const db = new OrchestrationDatabase(":memory:");
    const store = new OrchestrationStore(db, new ChangeFeed());
    const gateway = new T3GatewayLive(
      {
        echoHome: process.cwd(),
        masterEnvironmentId: target.environmentId,
        masterLoopbackUrl: "http://127.0.0.1:3773",
        getMasterLoopbackToken: async () => "master_tok",
        getSecret: async () => null,
        setSecret: async () => undefined,
        deleteSecret: async () => undefined,
        registerOrchestratorMcp: async () => undefined,
        revokeMasterSession: async () => true,
      },
      store,
    );
    const api = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ projects: [{ id: target.projectId, workspaceRoot: process.cwd() }] }),
      );
    try {
      const verifier = new CheckVerifier(store, gateway);
      const space = store.createSpace({ actor: "user", name: "Checks", color: "#123" });
      const goal = store.goals.createGoal({ actor: "user", spaceId: space.id, title: "Verify" });
      const fail = { ...target, mode: "shell", command: 'node -e "process.exit(1)"' } as const;
      const check = store.goals.createCheck({
        actor: "user",
        goalId: goal.id,
        text: "Tests pass",
        decider: "echo",
        verifierConfig: fail,
      });
      expect((await verifier.verifyCheck(check.id)).skippedReason).toBe("command_unapproved");
      expect(api).not.toHaveBeenCalled();
      store.goals.updateCheck("user", "user", check.id, {
        verifierApprovalDigest: computeCommandApprovalDigest(fail),
      });
      expect((await verifier.verifyCheck(check.id)).verified).toBe(false);
      expect(store.goals.getCheck(check.id)).toMatchObject({
        met: false,
        proofText: null,
        lastVerifiedAt: expect.any(String),
        lastCommandResult: {
          cwd: process.cwd(),
          exitCode: 1,
          durationMs: expect.any(Number),
          error: null,
          stdout: "",
          stderr: "",
        },
      });
      expect(store.goals.getGoal(goal.id)?.status).toBe("active");
      const pass = { ...fail, command: 'node -e "console.log(40 + 2)"' };
      store.goals.updateCheck("user", "user", check.id, { verifierConfig: pass });
      expect(store.goals.getCheck(check.id)?.lastCommandResult).toBeNull();
      expect((await verifier.verifyCheck(check.id)).skippedReason).toBe("command_unapproved");
      store.goals.updateCheck("user", "user", check.id, {
        verifierApprovalDigest: computeCommandApprovalDigest(pass),
      });
      expect((await verifier.verifyCheck(check.id)).verified).toBe(true);
      expect(store.goals.getCheck(check.id)).toMatchObject({
        met: true,
        lastCommandResult: { exitCode: 0, stdout: expect.stringMatching(/^42\r?\n$/u) },
      });
      expect(store.goals.getGoal(goal.id)?.status).toBe("achieved");
    } finally {
      api.mockRestore();
      db.close();
    }
  });
});
