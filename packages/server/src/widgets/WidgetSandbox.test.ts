// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture creates and removes isolated, on-disk state synchronously.
import * as DateTime from "effect/DateTime";
import * as NodeChildProcess from "node:child_process";
import { getEventListeners } from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type {
  ActionId,
  BoardId,
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ThreadId,
  WidgetId,
  WidgetManifest,
  WidgetSlug,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { createWidgetZipBase64, parseWidgetZipBase64 } from "./WidgetBundle.ts";
import { WidgetRepository } from "./WidgetRepository.ts";
import { WidgetRunner } from "./WidgetRunner.ts";
import {
  SubprocessWidgetSandbox,
  WIDGET_SANDBOX_NODE_FLAGS,
  WidgetHostCallError,
  assertAllowedHttpUrl,
  buildMinimalChildEnv,
  buildScrubbedSafeEnv,
  fetchPinnedHttp,
  isPrivateOrLoopbackIp,
  resolveAllowedHttpTarget,
  sanitizeWidgetRequestHeaders,
  type WidgetExecutionResult,
  type WidgetHostBridge,
} from "./WidgetSandbox.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const BASE_MANIFEST: WidgetManifest = {
  schemaVersion: 1,
  id: "demo-status" as WidgetSlug,
  title: "Demo Status",
  icon: "activity",
  sizes: ["s", "l", "xl"],
  defaultSize: "l",
  refreshSeconds: 60,
  capabilities: { echoRead: true, t3Read: true },
};

const RICH_BRIDGE: WidgetHostBridge = {
  readEchoState: async () => ({
    openActions: 3,
    spaces: [
      {
        id: "proj_1" as SpaceId,
        name: "Echo Core",
        color: "#6366f1",
        status: "active",
        orchestratorThreadId: null,
        createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
    ],
    goals: [
      {
        id: "goal_1" as GoalId,
        spaceId: "proj_1" as SpaceId,
        title: "Ship Widget Runtime",
        dueAt: null,
        closeMode: "auto",
        status: "active",
        loopEnabled: true,
        loopSchedule: null,
        createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
        achievedAt: null,
      },
    ],
    checks: [
      {
        id: "chk_1" as GoalCheckId,
        goalId: "goal_1" as GoalId,
        text: "All sandbox tests green",
        position: 0,
        status: "active",
        decider: "echo",
        verifierKind: "manual",
        verifierConfig: { kind: "manual" },
        verifierApprovalDigest: null,
        expectedProof: null,
        met: false,
        heldOpen: false,
        proofKind: null,
        proofText: null,
        proofBy: null,
        proofAt: null,
        lastVerifiedAt: null,
        lastCommandResult: null,
      },
    ],
    actions: [
      {
        id: "act_open" as ActionId,
        spaceId: "proj_1" as SpaceId,
        checkId: null,
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_1" as ThreadId,
        source: "echo",
        sourceRef: null,
        dedupeKey: "k1",
        kind: "approve",
        rank: 1,
        ask: "Approve release PR",
        summary: "Checks passed on main",
        options: [],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: null,
        payloadDigest: null,
        status: "open",
        snoozedUntil: null,
        resolvedBy: null,
        resolution: null,
        undo: null,
        createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
        resolvedAt: null,
      },
      {
        id: "act_done" as ActionId,
        spaceId: "proj_1" as SpaceId,
        checkId: null,
        environmentId: null,
        threadId: null,
        source: "echo",
        sourceRef: null,
        dedupeKey: "k2",
        kind: "review",
        rank: 2,
        ask: "Old resolved item",
        summary: "Already done",
        options: [],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: null,
        payloadDigest: null,
        status: "resolved",
        snoozedUntil: null,
        resolvedBy: "user",
        resolution: null,
        undo: null,
        createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
        resolvedAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
      },
    ],
    environments: [
      {
        environmentId: "env_master" as EnvironmentId,
        name: "Master",
        role: "master",
        endpointUrl: "http://127.0.0.1:3773",
        sessionSecretRef: "local",
        scopes: [],
        status: "online",
        t3Version: "0.9.0",
        capabilities: [],
        versionWarning: null,
        lastSeenAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
    ],
  }),
  readT3State: async () => ({
    threads: [
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_1" as ThreadId,
        title: "Build sandbox parity",
        status: "working",
        updatedAt: "2026-01-01T01:00:00.000Z",
      },
      {
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_2" as ThreadId,
        title: "Docs polish",
        status: "completed",
        updatedAt: "2026-01-01T02:00:00.000Z",
      },
    ],
    pullRequests: [
      {
        repository: "echo/core",
        number: 42,
        title: "Full Widget SDK parity",
        state: "open",
        checksState: "ok",
        url: "https://github.com/echo/core/pull/42",
        updatedAt: "2026-01-01T03:00:00.000Z",
      },
      {
        repository: "echo/core",
        number: 41,
        title: "Already merged PR",
        state: "merged",
        checksState: "ok",
        url: "https://github.com/echo/core/pull/41",
        updatedAt: "2026-01-01T01:00:00.000Z",
      },
    ],
    issues: [
      {
        key: "ECHO-10",
        title: "Fix sync retry",
        state: "open",
        url: "https://github.com/echo/core/issues/10",
      },
      {
        key: "ECHO-9",
        title: "Closed bug",
        state: "closed",
        url: "https://github.com/echo/core/issues/9",
      },
    ],
    usage: [
      {
        provider: "anthropic",
        label: "Claude",
        sessionPercent: 34,
        resetsAt: "2026-01-02T00:00:00.000Z",
      },
    ],
  }),
  callMcpTool: async (server, tool, args) => ({
    server,
    tool,
    echoed: args,
  }),
};

// These integration cases launch multiple real Git, Node or Electron processes.
// The sandbox's own per-execution limits remain unchanged.
const processIntegration = { timeout: 20_000 };

describe("WidgetSandbox security, SDK parity & isolation", () => {
  it("executes a valid widget in an isolated subprocess and renders declarative UI tree", async () => {
    const sandbox = new SubprocessWidgetSandbox();
    const res = await sandbox.run({
      slug: "demo-status",
      manifest: BASE_MANIFEST,
      approvedCapabilities: { echoRead: true },
      size: "l",
      config: {},
      bridge: RICH_BRIDGE,
      files: {
        "widget.json": JSON.stringify(BASE_MANIFEST),
        "widget.js": `
          import { defineWidget, ui } from "@echo/widget-sdk";
          export default defineWidget({
            async read(ctx) {
              const state = await ctx.echo.getState();
              return { count: state.openActions };
            },
            render(data) {
              return ui.stat(String(data.count), "Open Actions", { tone: "ok" });
            },
          });
        `,
      },
    });
    expect(res.data).toEqual({ count: 3 });
    expect(res.tree).toEqual({
      type: "stat",
      value: "3",
      label: "Open Actions",
      tone: "ok",
    });
  });

  it("executes a TypeScript widget with full ctx.echo, ctx.t3, ctx.http.get, ctx.mcp.call, and nav.openThread", async () => {
    const sandbox = new SubprocessWidgetSandbox({
      httpFetcher: async (url) => ({
        status: 200,
        ok: true,
        text: JSON.stringify({ status: "healthy", path: url.pathname }),
      }),
    });

    const manifest: WidgetManifest = {
      ...BASE_MANIFEST,
      id: "sdk-capabilities" as WidgetSlug,
      capabilities: {
        echoRead: true,
        t3Read: true,
        http: ["https://93.184.216.34"],
        mcp: [{ server: "linear", tool: "list_cycles" }],
      },
    };

    const reads: Parameters<WidgetHostBridge["readEchoState"]>[] = [];
    const res = await sandbox.run({
      slug: "sdk-capabilities",
      manifest,
      approvedCapabilities: manifest.capabilities,
      size: "l",
      config: { maxItems: 5 },
      bridge: {
        ...RICH_BRIDGE,
        readEchoState(...args) {
          reads.push(args);
          return RICH_BRIDGE.readEchoState();
        },
      },
      files: {
        "widget.json": JSON.stringify(manifest),
        "index.ts": `
          import { defineWidget, ui, nav } from "@echo/widget-sdk";
          import type { WidgetContext, WidgetPullRequestSummary, WidgetRenderOptions } from "@echo/widget-sdk";

          interface SpecData {
            readonly now: string;
            readonly ctxSize: string;
            readonly spaceCount: number;
            readonly goalCount: number;
            readonly checkCount: number;
            readonly openActionCount: number;
            readonly workingThreadCount: number;
            readonly prs: ReadonlyArray<WidgetPullRequestSummary>;
            readonly openIssueCount: number;
            readonly usageCount: number;
            readonly envCount: number;
            readonly httpStatus: number;
            readonly httpHealth: string;
            readonly mcpResult: unknown;
          }

          const DEFAULT_CAP = 8 as const;

          export default defineWidget<SpecData, { readonly maxItems?: number }>({
            async read(ctx: WidgetContext<{ readonly maxItems?: number }>): Promise<SpecData> {
              const spaces = await ctx.echo!.spaces();
              const goals = await ctx.echo!.goals();
              const checks = await ctx.echo!.checks();
              const openActions = await ctx.echo!.actions({ status: "open" });
              const workingThreads = await ctx.t3!.threads({ status: "working" });
              const prs = await ctx.t3!.pullRequests({ state: "open" });
              const openIssues = await ctx.t3!.issues({ state: "open" });
              const usage = await ctx.t3!.usage();
              const environments = await ctx.t3!.environments();
              const httpRes = await ctx.http!.get("https://93.184.216.34/health");
              const httpBody = httpRes.json() as { readonly status: string };
              const mcpResult = await ctx.mcp!.call("linear", "list_cycles", { team: "echo" });
              return {
                now: ctx.now,
                ctxSize: ctx.size,
                spaceCount: spaces.length,
                goalCount: goals.length,
                checkCount: checks.length,
                openActionCount: openActions.length,
                workingThreadCount: workingThreads.length,
                prs,
                openIssueCount: openIssues.length,
                usageCount: usage.length,
                envCount: environments.length,
                httpStatus: httpRes.status,
                httpHealth: httpBody.status,
                mcpResult,
              };
            },
            render(data: SpecData, { size, config }: WidgetRenderOptions<{ readonly maxItems?: number }>) {
              if (data.prs.length === 0) return ui.empty("No open pull requests.");
              const limit = config.maxItems ?? (size === "s" ? 3 : DEFAULT_CAP);
              return ui.stack([
                ui.list(
                  data.prs.slice(0, limit).map((pr) => ({
                    title: pr.title,
                    subtitle: \`\${pr.repository} #\${pr.number}\`,
                    onPress: nav.openUrl(pr.url),
                  })),
                ),
                ui.button(
                  "Open Thread (obj)",
                  nav.openThread({
                    environmentId: "env_master" as never,
                    threadId: "thr_1" as never,
                  }),
                ),
                ui.button(
                  "Open Thread (2-arg)",
                  nav.openThread("env_master" as never, "thr_1" as never),
                ),
              ]);
            },
          });
        `,
      },
    });

    const data = res.data as Record<string, unknown>;
    expect(typeof data.now).toBe("string");
    expect((data.now as string).endsWith("Z")).toBe(true);
    expect(data.ctxSize).toBe("l");
    expect(data.spaceCount).toBe(1);
    expect(data.goalCount).toBe(1);
    expect(data.checkCount).toBe(1);
    expect(data.openActionCount).toBe(1);
    expect(reads.slice(0, 4)).toEqual([["spaces"], ["goals"], ["checks"], ["actions", "open"]]);
    expect(reads.every((args) => args.length > 0)).toBe(true);
    expect(data.workingThreadCount).toBe(1);
    expect((data.prs as ReadonlyArray<unknown>).length).toBe(1);
    expect(data.openIssueCount).toBe(1);
    expect(data.usageCount).toBe(1);
    expect(data.envCount).toBe(1);
    expect(data.httpStatus).toBe(200);
    expect(data.httpHealth).toBe("healthy");
    expect(data.mcpResult).toEqual({
      server: "linear",
      tool: "list_cycles",
      echoed: { team: "echo" },
    });

    expect(res.tree.type).toBe("stack");
    if (res.tree.type === "stack") {
      expect(res.tree.children[0]?.type).toBe("list");
      expect(res.tree.children[1]).toEqual({
        type: "button",
        label: "Open Thread (obj)",
        onPress: {
          kind: "open_thread",
          threadRef: { environmentId: "env_master", threadId: "thr_1" },
        },
      });
      expect(res.tree.children[2]).toEqual({
        type: "button",
        label: "Open Thread (2-arg)",
        onPress: {
          kind: "open_thread",
          threadRef: { environmentId: "env_master", threadId: "thr_1" },
        },
      });
    }
  });

  it("supports multi-file local ./helper.ts imports and blocks node:fs, npm packages, and .. traversal", async () => {
    const sandbox = new SubprocessWidgetSandbox();

    const okRes = await sandbox.run({
      slug: "multi-file",
      manifest: BASE_MANIFEST,
      approvedCapabilities: { echoRead: true },
      size: "l",
      config: {},
      bridge: RICH_BRIDGE,
      files: {
        "widget.json": JSON.stringify(BASE_MANIFEST),
        "helper.ts": `
          import { formatTag } from "./lib/format";
          export interface CountInput { readonly n: number; }
          export function summarize(input: CountInput): string {
            return formatTag("Spaces", input.n);
          }
        `,
        "lib/format.ts": `
          export function formatTag(label: string, n: number): string {
            return \`\${label}: \${n}\`;
          }
        `,
        "index.ts": `
          import { defineWidget, ui } from "@echo/widget-sdk";
          import { summarize, type CountInput } from "./helper";
          export default defineWidget({
            async read(ctx) {
              const spaces = await ctx.echo!.spaces();
              const input: CountInput = { n: spaces.length };
              return { label: summarize(input) };
            },
            render(data) {
              return ui.badge(data.label, "ok");
            },
          });
        `,
      },
    });
    expect(okRes.tree).toEqual({ type: "badge", label: "Spaces: 1", tone: "ok" });

    // Blocked: node:fs
    await expect(
      sandbox.run({
        slug: "escape-import",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import fs from "node:fs";
            export default defineWidget({
              async read() { return fs.readFileSync("/etc/passwd", "utf8"); },
              render() { return ui.empty("x"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/only import from '@echo\/widget-sdk'/);

    // Blocked: npm package
    await expect(
      sandbox.run({
        slug: "escape-npm",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import _ from "lodash";
            export default defineWidget({
              async read() { return _.noop(); },
              render() { return ui.empty("x"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/only import from '@echo\/widget-sdk'/);

    // Blocked: .. traversal
    await expect(
      sandbox.run({
        slug: "escape-traversal",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import { steal } from "../other/secret";
            export default defineWidget({
              async read() { return steal(); },
              render() { return ui.empty("x"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/\.\./);
  });

  it("blocks ambient Node globals (process, require, fs), undeclared MCP tools, and scrubs exec env", async () => {
    const sandbox = new SubprocessWidgetSandbox();

    await expect(
      sandbox.run({
        slug: "escape-process",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "widget.js": `
            export default defineWidget({
              async read() { return { env: process.env }; },
              render() { return ui.empty("x"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/process is not defined/);

    // Undeclared MCP tool blocked
    await expect(
      sandbox.run({
        slug: "bad-mcp",
        manifest: BASE_MANIFEST,
        approvedCapabilities: { mcp: [{ server: "linear", tool: "list_cycles" }] },
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import { defineWidget, ui } from "@echo/widget-sdk";
            export default defineWidget({
              async read(ctx) {
                return ctx.mcp!.call("linear", "delete_everything", {});
              },
              render() { return ui.empty("x"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/not declared in approved capabilities\.mcp/);

    // Scrubbed env verification
    const fakeEnv = {
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      OPENAI_API_KEY: "sk-secret",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      GH_TOKEN: "ghp_secret",
      ECHO_SESSION_TOKEN: "tok-secret",
    };
    const safeExecEnv = buildScrubbedSafeEnv(fakeEnv);
    expect(safeExecEnv.PATH).toBe("/usr/bin");
    expect(safeExecEnv.SystemRoot).toBe("C:\\Windows");
    expect(safeExecEnv.OPENAI_API_KEY).toBeUndefined();
    expect(safeExecEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(safeExecEnv.GH_TOKEN).toBeUndefined();
    expect(safeExecEnv.ECHO_SESSION_TOKEN).toBeUndefined();

    const childEnv = buildMinimalChildEnv(fakeEnv);
    expect(childEnv.PATH).toBe("/usr/bin");
    expect(childEnv.OPENAI_API_KEY).toBeUndefined();

    // Exec allowlist runs node -e and sees scrubbed env (no secrets)
    const prevSecret = NodeProcess.env.ECHO_TEST_SANDBOX_SECRET;
    NodeProcess.env.ECHO_TEST_SANDBOX_SECRET = "must-not-leak";
    cleanups.push(() => {
      if (prevSecret === undefined) delete NodeProcess.env.ECHO_TEST_SANDBOX_SECRET;
      else NodeProcess.env.ECHO_TEST_SANDBOX_SECRET = prevSecret;
    });
    const execSpec = {
      command: NodeProcess.execPath,
      args: [
        "-e",
        "process.stdout.write(String(process.env.ECHO_TEST_SANDBOX_SECRET ?? 'SCRUBBED'))",
      ],
      timeoutMs: 5000,
      maxOutputBytes: 4096,
    };
    const execRes = await sandbox.run({
      slug: "exec-scrub-check",
      manifest: { ...BASE_MANIFEST, capabilities: { exec: [execSpec] } },
      approvedCapabilities: { exec: [execSpec] },
      size: "s",
      config: {},
      bridge: RICH_BRIDGE,
      files: {
        "widget.json": JSON.stringify(BASE_MANIFEST),
        "index.ts": `
          import { defineWidget, ui } from "@echo/widget-sdk";
          export default defineWidget({
            async read(ctx) {
              const out = await ctx.exec!.run(${JSON.stringify(execSpec.command)}, ${JSON.stringify(execSpec.args)});
              return { stdout: out.stdout, exitCode: out.exitCode };
            },
            render(data) {
              return ui.badge(data.stdout, "ok");
            },
          });
        `,
      },
    });
    expect(execRes.data).toEqual({ stdout: "SCRUBBED", exitCode: 0 });
  });

  it("rejects malformed WidgetUiNode trees and kills infinite loops in render() within renderMs budget", async () => {
    const sandbox = new SubprocessWidgetSandbox();

    // Malformed UI tree rejected by WidgetUiNode schema
    await expect(
      sandbox.run({
        slug: "bad-tree",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import { defineWidget } from "@echo/widget-sdk";
            export default defineWidget({
              async read() { return {}; },
              render() {
                return { type: "unknown_node_type", html: "<script>alert(1)</script>" } as never;
              },
            });
          `,
        },
      }),
    ).rejects.toThrow(/invalid WidgetUiNode tree/i);

    // Infinite loop in render() terminated cleanly at renderMs (200ms) instead of 10s wall limit
    await expect(
      sandbox.run({
        slug: "infinite-render",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import { defineWidget, ui } from "@echo/widget-sdk";
            export default defineWidget({
              async read() { return {}; },
              render() {
                while (true) {}
                return ui.empty("unreachable");
              },
            });
          `,
        },
      }),
    ).rejects.toThrow(/render\(\) exceeded the 200ms budget/);
  });

  it("blocks SSRF private/loopback/metadata IP ranges and undeclared HTTP origins", async () => {
    expect(isPrivateOrLoopbackIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrLoopbackIp("192.168.1.10")).toBe(true);
    expect(isPrivateOrLoopbackIp("::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("93.184.216.34")).toBe(false);

    await expect(
      assertAllowedHttpUrl("http://127.0.0.1:3773/api", ["http://127.0.0.1:3773"]),
    ).rejects.toThrow(/SSRF/);
    await expect(
      assertAllowedHttpUrl("http://169.254.169.254/latest/meta-data", ["http://169.254.169.254"]),
    ).rejects.toThrow(/SSRF/);
    await expect(
      assertAllowedHttpUrl("https://evil.example/data", ["https://api.github.com"]),
    ).rejects.toThrow(/not declared/);
  });

  it("rejects UI trees exceeding the 2,000-node limit", async () => {
    const sandbox = new SubprocessWidgetSandbox();
    await expect(
      sandbox.run({
        slug: "giant-tree",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "l",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "widget.js": `
            export default defineWidget({
              async read() { return {}; },
              render() {
                const kids = [];
                for (let i = 0; i < 2100; i++) kids.push(ui.badge("n" + i));
                return ui.stack(kids);
              },
            });
          `,
        },
      }),
    ).rejects.toThrow(/2000-node limit|131072-byte limit/);
  });

  it("invalidates every snapshot variant in the same transaction as the widget or grant", () => {
    const database = new OrchestrationDatabase(":memory:");
    cleanups.push(() => database.close());
    const store = new OrchestrationStore(database, new ChangeFeed());
    const actor = "user:test";
    const widgetId = "release" as WidgetId;
    const now = "2026-09-11T12:00:00.000Z";
    const original = store.boards.saveWidget(actor, {
      id: widgetId,
      kind: "custom",
      slug: BASE_MANIFEST.id,
      origin: "local",
      status: "ok",
      manifest: BASE_MANIFEST,
      manifestDigest: "m1",
      codeDigest: "c1",
      gitCommitSha: null,
      updatedAt: now,
    });
    const approval = store.boards.saveWidgetApproval(actor, {
      widgetId,
      capabilitiesDigest: "cap",
      codeDigest: null,
      approvedBySessionId: "owner",
      approvedAt: now,
      revokedAt: null,
    });
    const snapshots = () => store.getSnapshot().widgetSnapshots;
    const render = () => {
      for (const [size, configDigest] of [
        ["s", "default"],
        ["l", "custom"],
      ] as const) {
        store.boards.saveWidgetSnapshot(actor, {
          widgetId,
          size,
          configDigest,
          tree: { type: "empty", message: "Ready" },
          data: { private: true },
          error: null,
          refreshedAt: now,
          durationMs: 1,
        });
      }
    };
    render();
    const unchanged = snapshots();
    expect(unchanged).toHaveLength(2);
    const renamed = store.boards.saveWidget(actor, {
      ...original,
      appearance: { title: "Shipping" },
    });
    expect(snapshots()).toEqual(unchanged);
    expect(() =>
      store.atomic(() => {
        store.boards.saveWidget(actor, { ...renamed, codeDigest: "c2" });
        expect(snapshots()).toEqual([]);
        throw new Error("Rollback");
      }),
    ).toThrow("Rollback");
    expect(snapshots()).toEqual(unchanged);
    const edited = store.boards.saveWidget(actor, { ...renamed, codeDigest: "c2" });
    expect(snapshots()).toEqual([]);
    render();
    store.boards.saveWidget(actor, { ...edited, manifestDigest: "m2" });
    expect(snapshots()).toEqual([]);
    render();
    store.boards.saveWidgetApproval(actor, approval);
    expect(snapshots()).toEqual([]);
    render();
    store.boards.revokeWidgetApproval(actor, widgetId);
    expect(snapshots()).toEqual([]);
  });

  it(
    "runs all four templates, preserves good snapshots and schedules refreshes",
    processIntegration,
    async () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-wrunner-"));
      const db = new OrchestrationDatabase(":memory:");
      cleanups.push(() => {
        db.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      });

      const feed = new ChangeFeed();
      const store = new OrchestrationStore(db, feed);
      const repo = new WidgetRepository(tmpDir);
      const sandbox = new SubprocessWidgetSandbox();
      const runner = new WidgetRunner(store, repo, sandbox, RICH_BRIDGE);

      // 1. Create all 4 templates and verify live valid snapshots exist immediately
      const createdStatus = await runner.createWidget("user:test", {
        slug: "tpl-status" as WidgetSlug,
        title: "Live Status",
        template: "status",
        defaultSize: "l",
      });
      const createdPrs = await runner.createWidget("user:test", {
        slug: "tpl-prs" as WidgetSlug,
        title: "Open PRs",
        template: "prs",
        defaultSize: "l",
      });
      const createdActions = await runner.createWidget("user:test", {
        slug: "tpl-actions" as WidgetSlug,
        title: "Inbox Actions",
        template: "actions",
        defaultSize: "l",
      });
      const createdBlank = await runner.createWidget("user:test", {
        slug: "tpl-blank" as WidgetSlug,
        title: "Scratchpad",
        description: "My blank widget",
        template: "blank",
        defaultSize: "s",
      });

      const snapAfterCreate = store.getSnapshot();
      for (const rec of [createdStatus, createdPrs, createdActions, createdBlank]) {
        expect(rec.status).toBe("ok");
        const widgetSnap = snapAfterCreate.widgetSnapshots.find((s) => s.widgetId === rec.id);
        expect(widgetSnap).toBeDefined();
        expect(widgetSnap?.error).toBeNull();
        expect(widgetSnap?.tree).not.toBeNull();
      }

      // Duplicate slug rejected
      await expect(
        runner.createWidget("user:test", {
          slug: "tpl-status" as WidgetSlug,
          title: "Duplicate",
        }),
      ).rejects.toThrow(/already exists/);

      // 2. Only a failure of the same version can reuse the previous tree and data.
      const beforeFailure = store
        .getSnapshot()
        .widgetSnapshots.find((s) => s.widgetId === createdStatus.id)!;
      expect(beforeFailure.tree).not.toBeNull();
      expect(beforeFailure.data).not.toBeNull();
      const refresh = { actor: "user:test", widgetId: createdStatus.id, size: "l" as const };
      const outage = new WidgetRunner(
        store,
        repo,
        {
          run: async () => {
            throw new Error("Temporary outage");
          },
        },
        RICH_BRIDGE,
      );
      expect(await outage.refreshWidget(refresh)).toMatchObject({
        tree: beforeFailure.tree,
        data: beforeFailure.data,
        error: "Temporary outage",
      });

      const files = repo.readFiles("tpl-status" as WidgetSlug);
      runner.saveWidgetFiles({
        actor: "user:test",
        slug: "tpl-status" as WidgetSlug,
        files: {
          ...files,
          "index.ts": `
          import { defineWidget } from "@echo/widget-sdk";
          export default defineWidget({
            async read() { throw new Error("upstream service unavailable"); },
            render() { return { type: "empty", message: "never" }; },
          });
        `,
        },
        commitMessage: "Simulate runtime failure",
      });

      expect(store.getSnapshot().widgetSnapshots.some((s) => s.widgetId === createdStatus.id)).toBe(
        false,
      );
      const failedSnap = await runner.refreshWidget(refresh);
      expect(failedSnap.error).toContain("upstream service unavailable");
      expect(failedSnap.tree).toBeNull();
      expect(failedSnap.data).toBeNull();

      // 3. Scheduler respects refreshSeconds for placed visible board widgets
      const placement = store.boards.placeBoardWidget(
        "user:test",
        "board_root_default" as BoardId,
        createdPrs.id,
        "l",
      );
      expect(placement.configDigest).toBe(
        snapAfterCreate.widgetSnapshots.find((s) => s.widgetId === createdPrs.id)!.configDigest,
      );
      const freshlyRefreshedCount = await runner.runScheduledRefreshes(
        Date.parse(
          snapAfterCreate.widgetSnapshots.find((s) => s.widgetId === createdPrs.id)!.refreshedAt,
        ) + 10_000,
      );
      expect(freshlyRefreshedCount).toBe(0);

      const dueCount = await runner.runScheduledRefreshes(
        Date.parse(
          snapAfterCreate.widgetSnapshots.find((s) => s.widgetId === createdPrs.id)!.refreshedAt,
        ) + 120_000,
      );
      expect(dueCount).toBe(1);
      // A changed configuration must refresh even when the previous placement was fresh.
      const changed = store.boards.updateBoardWidget("user:test", placement.id, {
        config: { filter: "mine", count: 5 },
      });
      expect(changed.configDigest).not.toBe(placement.configDigest);
      expect(store.boards.getBoardWidget(placement.id)?.configDigest).toBe(changed.configDigest);
      expect(await runner.runScheduledRefreshes()).toBe(1);
      const snapshots = store
        .getSnapshot()
        .widgetSnapshots.filter((s) => s.widgetId === createdPrs.id);
      expect(snapshots.map((s) => s.configDigest).sort()).toEqual(
        [placement.configDigest, changed.configDigest].sort(),
      );
      runner.stopRefreshScheduler();
    },
  );

  it(
    "persists widget commits, restores history and round-trips .echo-widget.zip",
    processIntegration,
    () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-wrepo-"));
      cleanups.push(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true }));

      const repo = new WidgetRepository(tmpDir);
      const slug = "demo-status" as WidgetSlug;
      const v1 = repo.saveFiles(
        slug,
        {
          "widget.json": JSON.stringify(BASE_MANIFEST, null, 2),
          "widget.tsx":
            "export default defineWidget({ read: async () => 1, render: () => ui.empty('v1') });",
        },
        "Initial v1",
      );
      repo.saveFiles(
        slug,
        {
          "widget.json": JSON.stringify(BASE_MANIFEST, null, 2),
          "widget.tsx":
            "export default defineWidget({ read: async () => 2, render: () => ui.empty('v2') });",
        },
        "Update v2",
      );

      const history = repo.listHistory(slug);
      expect(history.length).toBeGreaterThanOrEqual(2);

      const restored = repo.restore(slug, v1.commitSha);
      expect(restored.files["widget.tsx"]).toContain("v1");

      const zipB64 = createWidgetZipBase64(restored.files);
      const parsed = parseWidgetZipBase64(zipB64);
      expect(parsed.slug).toBe(slug);
      expect(parsed.files["widget.tsx"]).toContain("v1");

      // Path traversal zip rejected
      expect(() =>
        createWidgetZipBase64({
          "../evil.txt": "nope",
        }),
      ).toThrow(/unsafe bundle path/i);
    },
  );

  it(
    "preserves widget files and allows retry after a failed Git edit or deletion",
    processIntegration,
    () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-widget-rollback-"));
      cleanups.push(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true }));
      const repo = new WidgetRepository(tmpDir);
      const slug = "demo-status" as WidgetSlug;
      const original = { "widget.json": JSON.stringify(BASE_MANIFEST), "index.ts": "original" };
      const saved = repo.saveFiles(slug, original, "Initial widget");
      const lock = NodePath.join(repo.repoRoot, ".git", "HEAD.lock");
      NodeFS.writeFileSync(lock, "", { flag: "wx" });
      expect(() =>
        repo.saveFiles(slug, { ...original, "index.ts": "changed" }, "Update"),
      ).toThrow();
      expect(repo.readFiles(slug)).toEqual(original);
      expect(() => repo.delete(slug)).toThrow();
      expect(repo.readFiles(slug)).toEqual(original);
      expect(repo.listHistory(slug).map((entry) => entry.commitSha)).toEqual([saved.commitSha]);
      NodeFS.unlinkSync(lock);
      expect(repo.delete(slug)).toBe(true);
      expect(repo.delete(slug)).toBe(false);
      expect(repo.readFiles(slug)).toEqual({});
    },
  );

  it(
    "checks files before approval and refresh and discards results after an edit",
    processIntegration,
    async () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-widget-approval-"));
      const db = new OrchestrationDatabase(":memory:");
      cleanups.push(() => {
        db.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      });
      const store = new OrchestrationStore(db, new ChangeFeed());
      const repo = new WidgetRepository(tmpDir);
      let result = Promise.withResolvers<WidgetExecutionResult>();
      let runs = 0;
      const runner = new WidgetRunner(
        store,
        repo,
        {
          run: () => {
            runs++;
            return result.promise;
          },
        },
        RICH_BRIDGE,
      );
      const slug = BASE_MANIFEST.id;
      const actor = "user:test";
      const manifest = { ...BASE_MANIFEST, capabilities: { http: ["https://example.com"] } };
      const save = (code: string, id = slug) =>
        runner.saveWidgetFiles({
          actor,
          slug,
          files: {
            "widget.json": JSON.stringify({ ...manifest, id }),
            "index.ts": code,
            "lib\\helper.ts": "export const count = 1;",
          },
          commitMessage: "Save widget",
        });

      const initial = save("v1");
      const approval = { actor, widgetId: initial.id, sessionId: "test", includeExec: false };
      const refresh = { actor, widgetId: initial.id, size: "s" as const };
      expect(initial.status).toBe("needs_approval");
      expect(runner.approveWidget(approval).status).toBe("ok");
      NodeFS.writeFileSync(NodePath.join(repo.repoRoot, slug, "lib", "helper.ts"), "edited");
      await expect(runner.refreshWidget(refresh)).rejects.toThrow(/changed on disk/);
      expect(store.boards.getWidget(initial.id)?.status).toBe("needs_approval");
      expect(runs).toBe(0);
      NodeFS.writeFileSync(NodePath.join(repo.repoRoot, slug, "index.ts"), "another edit");
      expect(() => runner.approveWidget(approval)).toThrow(/changed on disk/);
      expect(store.boards.getWidget(initial.id)?.status).toBe("needs_approval");

      runner.approveWidget(approval);
      const grant = store.boards.getActiveWidgetApproval(initial.id)!;
      const beforeReapproval = runner.refreshWidget(refresh);
      store.boards.saveWidgetApproval(actor, grant);
      result.resolve({ data: 1, tree: { type: "empty", message: "old" }, durationMs: 1 });
      await expect(beforeReapproval).rejects.toThrow(/changed during refresh/);
      expect(store.getSnapshot().widgetSnapshots).toHaveLength(0);

      result = Promise.withResolvers<WidgetExecutionResult>();
      const beforeRevocation = runner.refreshWidget(refresh);
      store.boards.revokeWidgetApproval(actor, initial.id);
      result.reject(new Error("Late sandbox failure"));
      await expect(beforeRevocation).rejects.toThrow(/changed during refresh/);
      expect(store.getSnapshot().widgetSnapshots).toHaveLength(0);

      runner.approveWidget(approval);
      result = Promise.withResolvers<WidgetExecutionResult>();
      const inFlight = runner.refreshWidget(refresh);
      expect(runs).toBe(3);
      const revised = save("v2");
      result.resolve({ data: 1, tree: { type: "empty", message: "old" }, durationMs: 1 });
      await expect(inFlight).rejects.toThrow(/changed during refresh/);
      expect(store.boards.getWidget(initial.id)).toEqual(revised);
      expect(store.getSnapshot().widgetSnapshots).toHaveLength(0);

      const invalid = save("v3", "wrong-id" as WidgetSlug);
      expect(invalid.status).toBe("invalid");
      expect(invalid.manifest).toBeNull();
      expect(() => runner.approveWidget(approval)).toThrow(/invalid manifest/);
      expect((await runner.checkWidget(slug)).errors.join(" ")).toContain("must match widget slug");
      expect(runs).toBe(3);
    },
  );

  it(
    "resets approvals on replacement import and retains them on sync and restore",
    processIntegration,
    () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-widget-reimport-"));
      const db = new OrchestrationDatabase(":memory:");
      cleanups.push(() => {
        db.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      });
      const store = new OrchestrationStore(db, new ChangeFeed());
      const runner = new WidgetRunner(
        store,
        new WidgetRepository(tmpDir),
        new SubprocessWidgetSandbox(),
        RICH_BRIDGE,
      );
      const actor = "user:test";
      const slug = BASE_MANIFEST.id;
      const files = {
        "widget.json": JSON.stringify({
          ...BASE_MANIFEST,
          capabilities: { http: ["https://example.com"] },
        }),
        "index.ts":
          "export default defineWidget({ read: async () => 1, render: () => ui.empty('ok') });",
      };
      const saved = runner.saveWidgetFiles({ actor, slug, files, commitMessage: "Local widget" });
      const approval = { actor, widgetId: saved.id, sessionId: "test", includeExec: false };
      expect(runner.approveWidget(approval).status).toBe("ok");

      const replacement = { actor, slug, files, commitMessage: "Import replacement" };
      expect(() => runner.importWidget({ ...replacement, replace: null })).toThrow(
        /already exists/,
      );
      expect(() =>
        runner.importWidget({ ...replacement, replace: { ...saved, codeDigest: "stale" } }),
      ).toThrow(/changed/);
      expect(store.boards.getActiveWidgetApproval(saved.id)).not.toBeNull();
      const imported = runner.importWidget({
        ...replacement,
        replace: saved,
      });
      expect(imported.id).toBe(saved.id);
      expect(store.boards.getWidget(saved.id)).toMatchObject({
        status: "needs_approval",
        origin: "imported",
      });
      expect(store.boards.getActiveWidgetApproval(saved.id)).toBeNull();

      const trusted = runner.approveWidget(approval);
      expect(trusted.status).toBe("ok");
      runner.syncRepoToStore();
      expect(store.boards.getWidget(saved.id)).toEqual(trusted);
      const restored = runner.restoreWidgetCommit(actor, slug, saved.gitCommitSha!);
      expect(restored).toMatchObject({ status: "ok", origin: "imported" });
      expect(store.boards.getActiveWidgetApproval(saved.id)?.codeDigest).toBe(saved.codeDigest);
    },
  );

  it(
    "keeps a read-only import untrusted across interruption between Git and SQLite",
    processIntegration,
    () => {
      const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-widget-interrupted-"));
      const db = new OrchestrationDatabase(":memory:");
      cleanups.push(() => {
        db.close();
        NodeFS.rmSync(home, { recursive: true, force: true });
      });
      const store = new OrchestrationStore(db, new ChangeFeed());
      const repo = new WidgetRepository(home);
      const slug = BASE_MANIFEST.id;
      const files = {
        "widget.json": JSON.stringify({ ...BASE_MANIFEST, capabilities: { echoRead: true } }),
        "index.ts": "export default {}",
      };
      const runner = new WidgetRunner(
        store,
        new WidgetRepository(home),
        new SubprocessWidgetSandbox(),
        RICH_BRIDGE,
      );
      for (const version of [files, { ...files, "index.ts": "export default { changed: true }" }]) {
        repo.beginImport(slug, version);
        const saved = repo.saveFiles(slug, version, "Interrupted import");
        runner.syncRepoToStore();
        expect(store.boards.getWidgetBySlug(slug)).toMatchObject({
          status: "needs_approval",
          origin: "imported",
          gitCommitSha: saved.commitSha,
        });
        expect(repo.isInterruptedImport(slug, version)).toBe(false);
      }
      expect(repo.listHistory(slug)).toHaveLength(2);
    },
  );

  it("blocks outer-realm VM escapes (ui.stat.constructor, nav.openUrl.constructor, thenable resolve.constructor)", async () => {
    const sandbox = new SubprocessWidgetSandbox();

    // 1. Classic prototype-chain escape via ui.stat.constructor("return process")()
    await expect(
      sandbox.run({
        slug: "escape-ui",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import { defineWidget, ui } from "@echo/widget-sdk";
            export default defineWidget({
              async read() {
                const proc = (ui.stat as any).constructor("return process")();
                return { pid: proc.pid };
              },
              render(data) { return ui.stat(String(data.pid), "PID"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/Code generation from strings disallowed/i);

    // 2. Escape attempt via nav.openUrl.constructor & ctx.echo.spaces.constructor
    await expect(
      sandbox.run({
        slug: "escape-ctx",
        manifest: BASE_MANIFEST,
        approvedCapabilities: { echoRead: true },
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import { defineWidget, ui, nav } from "@echo/widget-sdk";
            export default defineWidget({
              async read(ctx) {
                const fn = (ctx.echo!.spaces as any).constructor("return process");
                return { ok: Boolean(fn()) };
              },
              render() { return ui.button("go", nav.refresh()); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/Code generation from strings disallowed/i);

    // 3. Escape attempt via malicious thenable receiving Promise resolve callback
    await expect(
      sandbox.run({
        slug: "escape-thenable",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: RICH_BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "index.ts": `
            import { defineWidget, ui } from "@echo/widget-sdk";
            export default defineWidget({
              read() {
                return {
                  then(resolve: any) {
                    const proc = resolve.constructor("return process")();
                    resolve({ version: proc.version });
                  },
                };
              },
              render(data: any) { return ui.stat(String(data.version), "Ver"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/Code generation from strings disallowed/i);
  });

  it("blocks IPv6 link-local fe80::/10, expanded loopback, and IPv4-mapped IPv6 in isPrivateOrLoopbackIp", () => {
    expect(isPrivateOrLoopbackIp("fe80::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("fe81::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("fe90::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("fea0::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("febf::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("0:0:0:0:0:0:0:1")).toBe(true);
    expect(isPrivateOrLoopbackIp("0:0:0:0:0:0:0:0")).toBe(true);
    expect(isPrivateOrLoopbackIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrLoopbackIp("fc00::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("fd12:3456::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("2606:4700:4700::1111")).toBe(false);
  });

  it(
    "protects built-in slugs, validates saves atomically and removes newer files on restore",
    processIntegration,
    async () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-wharden-"));
      const db = new OrchestrationDatabase(":memory:");
      cleanups.push(() => {
        db.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      });

      const feed = new ChangeFeed();
      const store = new OrchestrationStore(db, feed);
      const repo = new WidgetRepository(tmpDir);
      const sandbox = new SubprocessWidgetSandbox();
      const runner = new WidgetRunner(store, repo, sandbox, RICH_BRIDGE);

      // 1. Built-in widget slugs rejected everywhere
      for (const reserved of ["brief", "goals", "landed", "builds", "rules"] as Array<WidgetSlug>) {
        await expect(
          runner.createWidget("user:test", { slug: reserved, title: "Spoof" }),
        ).rejects.toThrow(/Built-in widget slug/i);
        expect(() =>
          runner.saveWidgetFiles({
            actor: "user:test",
            slug: reserved,
            files: { "widget.json": "{}", "index.ts": "" },
            commitMessage: "Spoof",
          }),
        ).toThrow(/Built-in widget slug/i);
        expect(() => runner.deleteWidget("user:test", reserved)).toThrow(/Built-in widget/i);
      }

      // 2. saveFiles validates ALL paths BEFORE modifying existing files on disk
      const slug = "atomic-widget" as WidgetSlug;
      const v1 = repo.saveFiles(
        slug,
        {
          "widget.json": JSON.stringify({ ...BASE_MANIFEST, id: slug }, null, 2),
          "index.ts":
            "export default defineWidget({ read: async () => 1, render: () => ui.empty('v1') });",
        },
        "v1",
      );
      expect(() =>
        repo.saveFiles(
          slug,
          {
            "widget.json": JSON.stringify({ ...BASE_MANIFEST, id: slug }, null, 2),
            "../escape.ts": "evil",
          },
          "bad batch",
        ),
      ).toThrow(/Unsafe widget file path/i);
      // Original v1 files must remain completely intact!
      expect(repo.readFiles(slug)["index.ts"]).toContain("v1");
      expect(() =>
        repo.saveFiles(slug, { lib: "file", "lib/helper.ts": "nested" }, "Conflicting paths"),
      ).toThrow(/Conflicting widget path/);
      expect(() => repo.saveFiles(slug, { "index.ts": "uncommitted" }, "")).toThrow();
      expect(repo.readFiles(slug)["index.ts"]).toContain("v1");

      const git = (...args: Array<string>) =>
        NodeChildProcess.execFileSync("git", args, {
          cwd: repo.repoRoot,
          encoding: "utf8",
          windowsHide: true,
        }).trim();
      expect(git("status", "--porcelain")).toBe("");
      NodeFS.writeFileSync(NodePath.join(repo.repoRoot, "unrelated.txt"), "staged change");
      git("add", "unrelated.txt");

      // 3. restore removes files that were added in later commits
      repo.saveFiles(
        slug,
        {
          "widget.json": JSON.stringify({ ...BASE_MANIFEST, id: slug }, null, 2),
          "index.ts":
            "export default defineWidget({ read: async () => 2, render: () => ui.empty('v2') });",
          "extra-later.ts": "export const later = true;",
        },
        "v2 with extra file",
      );
      expect(repo.readFiles(slug)["extra-later.ts"]).toContain("later");
      expect(git("diff", "--cached", "--name-only")).toBe("unrelated.txt");

      const restored = repo.restore(slug, v1.commitSha);
      expect(restored.files["index.ts"]).toContain("v1");
      expect(restored.files["extra-later.ts"]).toBeUndefined();
      expect(repo.readFiles(slug)["extra-later.ts"]).toBeUndefined();

      // 4. deleteWidget removes custom widget from repo and store cleanly
      const saved = runner.saveWidgetFiles({
        actor: "user:test",
        slug,
        files: restored.files,
        commitMessage: "register",
      });
      expect(store.boards.getWidget(saved.id)).not.toBeNull();
      expect(runner.deleteWidget("user:test", slug)).toBe(true);
      expect(store.boards.getWidget(saved.id)).toBeNull();
      expect(repo.readFiles(slug)).toEqual({});
    },
  );

  it(
    "isolates Electron mode, restores the harness and flushes large payloads",
    processIntegration,
    async () => {
      // 1. Minimal child env ALWAYS sets ELECTRON_RUN_AS_NODE=1 while scrubbing secrets
      const minimalEnv = buildMinimalChildEnv({
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "secret-key",
        ECHO_TOKEN: "secret-tok",
      });
      expect(minimalEnv.ELECTRON_RUN_AS_NODE).toBe("1");
      expect(minimalEnv.PATH).toBe("/usr/bin");
      expect(minimalEnv.ANTHROPIC_API_KEY).toBeUndefined();
      expect(minimalEnv.ECHO_TOKEN).toBeUndefined();

      // Even if source env explicitly sets ELECTRON_RUN_AS_NODE=0, minimal child env forces "1"
      expect(buildMinimalChildEnv({ ELECTRON_RUN_AS_NODE: "0" }).ELECTRON_RUN_AS_NODE).toBe("1");

      // 2. Scrubbed exec.run env MUST NOT leak ELECTRON_RUN_AS_NODE to user commands
      const execEnv = buildScrubbedSafeEnv({
        PATH: "/usr/bin",
        ELECTRON_RUN_AS_NODE: "1",
        OPENAI_API_KEY: "secret",
      });
      expect(execEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect(execEnv.OPENAI_API_KEY).toBeUndefined();

      // 3. Self-healing harness recreation if OS temp cleaner deletes scratchDir between runs
      // macOS temporary homes often have a symlink ancestor (/var -> /private/var).
      // Exercise both the Node and packaged Electron entry points through that layout.
      const parent = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-sandbox-heal-"));
      cleanups.push(() => NodeFS.rmSync(parent, { recursive: true, force: true }));
      const real = NodePath.join(parent, "private");
      NodeFS.mkdirSync(real);
      const alias = NodePath.join(parent, "alias");
      NodeFS.symlinkSync(real, alias, "junction");
      expect(() => new SubprocessWidgetSandbox({ scratchDir: alias })).toThrow();
      const scratchDir = NodePath.join(alias, "scratch");
      const sandbox = new SubprocessWidgetSandbox({ scratchDir });
      // Wipe the harness file after construction to simulate OS temp cleaner
      for (const entry of NodeFS.readdirSync(scratchDir)) {
        NodeFS.rmSync(NodePath.join(scratchDir, entry), { force: true });
      }
      expect(NodeFS.readdirSync(scratchDir)).toHaveLength(0);

      // 4. Large payload (>70 KiB data) + TS type stripping flushes cleanly before child exits
      const largeWidgetFiles = {
        "widget.json": JSON.stringify(BASE_MANIFEST),
        "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        interface LargeData { readonly blob: string; readonly count: number; }
        export default defineWidget({
          async read(): Promise<LargeData> {
            return { blob: "界".repeat(75_000), count: 75_000 };
          },
          render(data: LargeData, { size }) {
            return ui.stat(String(data.count), "Size " + size, { tone: "ok" });
          },
        });
      `,
      };
      for (const size of ["s", "l", "xl"] as const) {
        const res = await sandbox.run({
          slug: "demo-status",
          manifest: BASE_MANIFEST,
          approvedCapabilities: {},
          size,
          config: {},
          bridge: RICH_BRIDGE,
          files: largeWidgetFiles,
        });
        expect((res.data as { count: number; blob: string }).count).toBe(75_000);
        expect((res.data as { blob: string }).blob).toBe("界".repeat(75_000));
        expect(res.tree).toEqual({
          type: "stat",
          value: "75000",
          label: `Size ${size}`,
          tone: "ok",
        });
      }
      expect(NodeFS.readdirSync(scratchDir).some((f) => f.endsWith(".mjs"))).toBe(true);

      // 5. Real bundled Electron binary smoke test (when Electron dist is installed in workspace)
      const candidateElectronBins = [
        NodePath.resolve(
          import.meta.dirname,
          "../../../../apps/desktop/node_modules/electron/dist",
          NodeProcess.platform === "win32"
            ? "electron.exe"
            : NodeProcess.platform === "darwin"
              ? "Electron.app/Contents/MacOS/Electron"
              : "electron",
        ),
        NodePath.resolve(
          import.meta.dirname,
          "../../../../.build/t3code/apps/desktop/node_modules/electron/dist",
          NodeProcess.platform === "win32"
            ? "electron.exe"
            : NodeProcess.platform === "darwin"
              ? "Electron.app/Contents/MacOS/Electron"
              : "electron",
        ),
      ];
      const electronBin = candidateElectronBins.find((candidate) => NodeFS.existsSync(candidate));
      if (electronBin) {
        const electronSandbox = new SubprocessWidgetSandbox({ scratchDir, execPath: electronBin });
        for (const size of ["s", "l", "xl"] as const) {
          const electronRes = await electronSandbox.run({
            slug: "demo-status",
            manifest: BASE_MANIFEST,
            approvedCapabilities: {},
            size,
            config: {},
            bridge: RICH_BRIDGE,
            files: largeWidgetFiles,
          });
          expect(electronRes.tree).toEqual({
            type: "stat",
            value: "75000",
            label: `Size ${size}`,
            tone: "ok",
          });
        }
      }
    },
  );
});

/** Starts the sandbox harness as its own process and returns the first protocol message. */
function firstHarnessMessage(
  harnessPath: string,
  flags: ReadonlyArray<string>,
): Promise<{ readonly message: Record<string, unknown>; readonly exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-w-harness-"));
    cleanups.push(() =>
      NodeFS.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
    );
    const child = NodeChildProcess.spawn(NodeProcess.execPath, [...flags, harnessPath], {
      cwd,
      env: buildMinimalChildEnv(),
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      // Stops a harness that neither answers nor exits.
      signal: AbortSignal.timeout(10_000),
      killSignal: "SIGKILL",
    });
    let buffer = "";
    let message: Record<string, unknown> | null = null;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1 || message !== null) return;
      message = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>;
      // A harness that is ready waits for a widget. Closing its input lets it exit.
      child.stdin.end();
    });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      if (message === null) reject(new Error("The harness produced no message."));
      else resolve({ message, exitCode });
    });
  });
}

describe("WidgetSandbox hardening", () => {
  const run = (
    sandbox: SubprocessWidgetSandbox,
    source: string,
    overrides: {
      readonly bridge?: WidgetHostBridge;
      readonly capabilities?: WidgetManifest["capabilities"];
      readonly signal?: AbortSignal;
    } = {},
  ) =>
    sandbox.run({
      ...(overrides.signal ? { signal: overrides.signal } : {}),
      slug: "hardening",
      manifest: BASE_MANIFEST,
      approvedCapabilities: overrides.capabilities ?? { echoRead: true },
      size: "s",
      config: {},
      bridge: overrides.bridge ?? RICH_BRIDGE,
      files: {
        "widget.json": JSON.stringify(BASE_MANIFEST),
        "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk";\n${source}`,
      },
    });

  it("rejects a cancelled refresh before spawning a child", async () => {
    const reason = new Error("Stopped");
    const sandbox = new SubprocessWidgetSandbox({ execPath: "no-such-widget-runtime" });
    await expect(run(sandbox, "", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });

  it(
    "stops a running refresh and its host requests without draining the queue",
    processIntegration,
    async () => {
      const controller = new AbortController();
      const reason = new Error("Stopped");
      const requests: AbortSignal[] = [];
      const sandbox = new SubprocessWidgetSandbox({
        httpFetcher: (_url, _headers, signal) =>
          new Promise((_resolve, reject) => {
            requests.push(signal);
            signal.addEventListener("abort", () => reject(reason), { once: true });
            if (requests.length === 8) controller.abort(reason);
          }),
      });
      await expect(
        run(
          sandbox,
          `export default defineWidget({
            async read(ctx) {
              return Promise.all(Array.from({ length: 16 }, () => ctx.http!.get("https://93.184.216.34/")));
            },
            render() { return ui.empty("done"); },
          });`,
          { signal: controller.signal, capabilities: { http: ["https://93.184.216.34"] } },
        ),
      ).rejects.toBe(reason);
      expect(requests).toHaveLength(8);
      expect(requests.every((signal) => signal.aborted)).toBe(true);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    },
  );

  it("detaches the scheduler's abort listener on success", processIntegration, async () => {
    const { signal } = new AbortController();
    await run(
      new SubprocessWidgetSandbox(),
      `export default defineWidget({ async read() { return {}; }, render() { return ui.empty("done"); } });`,
      { signal },
    );
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  });

  it(
    "denies every permission by default and refuses to start without the permission model",
    processIntegration,
    async () => {
      expect(WIDGET_SANDBOX_NODE_FLAGS).toContain("--permission");
      expect(WIDGET_SANDBOX_NODE_FLAGS).toContain("--disallow-code-generation-from-strings");
      // Nothing is granted back: no filesystem, network, worker, subprocess, addon or WASI access.
      expect(WIDGET_SANDBOX_NODE_FLAGS.filter((flag) => flag.startsWith("--allow-"))).toEqual([]);

      const scratchDir = NodeFS.mkdtempSync(
        NodePath.join(NodeOS.tmpdir(), "echo-sandbox-lockdown-"),
      );
      cleanups.push(() => NodeFS.rmSync(scratchDir, { recursive: true, force: true }));
      expect(() => new SubprocessWidgetSandbox({ scratchDir })).not.toThrow();
      const harnessName = NodeFS.readdirSync(scratchDir).find((name) => name.endsWith(".mjs"));
      expect(harnessName).toBeDefined();
      const harnessPath = NodeFS.realpathSync.native(NodePath.join(scratchDir, harnessName!));

      // With the sandbox flags the harness reports the lockdown it verified.
      const locked = await firstHarnessMessage(harnessPath, WIDGET_SANDBOX_NODE_FLAGS);
      expect(locked.message).toMatchObject({
        type: "ready",
        lockdown: { permission: true, codeGeneration: false },
      });

      // Without them it must not accept a widget at all.
      const open = await firstHarnessMessage(harnessPath, [
        "--disable-warning=ExperimentalWarning",
      ]);
      expect(open.message).toMatchObject({ type: "result", ok: false });
      expect(String(open.message.error)).toMatch(
        /refused to start.*permission model is not active/,
      );
      expect(open.exitCode).not.toBe(0);

      // Dropping only the code-generation flag is refused as well.
      const partial = await firstHarnessMessage(
        harnessPath,
        WIDGET_SANDBOX_NODE_FLAGS.filter(
          (flag) => flag !== "--disallow-code-generation-from-strings",
        ),
      );
      expect(partial.message).toMatchObject({ type: "result", ok: false });
      expect(String(partial.message.error)).toMatch(/code generation from strings is not disabled/);
    },
  );

  it(
    "restores a harness file that was modified on disk before running it",
    processIntegration,
    async () => {
      const scratchDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-sandbox-tamper-"));
      cleanups.push(() => NodeFS.rmSync(scratchDir, { recursive: true, force: true }));
      const sandbox = new SubprocessWidgetSandbox({ scratchDir });
      const harnessName = NodeFS.readdirSync(scratchDir).find((name) => name.endsWith(".mjs"))!;
      const harnessPath = NodePath.join(scratchDir, harnessName);
      const original = NodeFS.readFileSync(harnessPath, "utf8");
      NodeFS.writeFileSync(harnessPath, "process.exit(0);\n");

      const res = await run(
        sandbox,
        `export default defineWidget({ async read() { return { ok: true }; }, render() { return ui.empty("fine"); } });`,
      );
      expect(res.tree).toEqual({ type: "empty", message: "fine" });
      expect(NodeFS.readFileSync(harnessPath, "utf8")).toBe(original);
    },
  );

  it(
    "replaces host failures with fixed messages and passes only plain data to the widget",
    processIntegration,
    async () => {
      const reported: Array<{ readonly method: string; readonly error: unknown }> = [];
      const sandbox = new SubprocessWidgetSandbox({
        onHostError: ({ method, error }) => reported.push({ method, error }),
      });
      const hostFailure = new Error(
        "ENOENT: C:\\Users\\someone\\secret.db (token=not-for-widgets)",
      );
      const bridge: WidgetHostBridge = {
        readEchoState: async () => {
          throw hostFailure;
        },
        // A live host object: a function, a promise, a class instance and a cycle-free Map.
        readT3State: async () => ({
          threads: [
            {
              title: "kept",
              when: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
              fn: () => "host",
              pending: Promise.resolve(1),
              map: new Map([["k", 1]]),
            },
          ],
        }),
      };

      const res = await run(
        sandbox,
        `export default defineWidget({
        async read(ctx) {
          let failure = { message: "", inRealmError: false, keys: [] as string[] };
          try {
            await ctx.echo!.getState();
          } catch (err) {
            failure = {
              message: String((err as Error).message),
              inRealmError: err instanceof Error,
              keys: Object.getOwnPropertyNames(err).sort(),
            };
          }
          const threads = await ctx.t3!.threads();
          const first = threads[0] as Record<string, unknown>;
          return {
            failure,
            title: first.title,
            when: first.when,
            fnType: typeof first.fn,
            pending: first.pending,
            map: first.map,
            plainObject: Object.getPrototypeOf(first) === Object.prototype,
            plainArray: Array.isArray(threads) && Object.getPrototypeOf(threads) === Array.prototype,
          };
        },
        render() { return ui.empty("done"); },
      });`,
        { bridge, capabilities: { echoRead: true, t3Read: true } },
      );

      expect(res.data).toEqual({
        failure: {
          message: 'Host call "echo.getState" failed.',
          inRealmError: true,
          keys: ["message", "stack"],
        },
        title: "kept",
        when: "1970-01-01T00:00:00.000Z",
        fnType: "undefined",
        pending: {},
        map: {},
        plainObject: true,
        plainArray: true,
      });
      // The host keeps the real error for its own diagnostics.
      expect(reported).toEqual([{ method: "echo.getState", error: hostFailure }]);
    },
  );

  it(
    "keeps every value the widget can reach inside its own realm, including near stack exhaustion",
    processIntegration,
    async () => {
      const res = await run(
        new SubprocessWidgetSandbox(),
        `export default defineWidget({
        async read(ctx) {
          const observed = { foreign: 0, caught: 0 };
          const check = (value: unknown) => {
            observed.caught += 1;
            if (!(value instanceof Error)) observed.foreign += 1;
          };
          // Start a host call from as deep in the stack as the engine allows.
          let pending: Promise<unknown> | null = null;
          const dive = (depth: number): void => {
            try {
              dive(depth + 1);
            } catch (err) {
              check(err);
              if (pending === null) {
                try {
                  pending = ctx.echo!.spaces();
                } catch (inner) {
                  check(inner);
                }
              }
              if (depth > 0) throw err;
            }
          };
          dive(0);
          let spaces: unknown = null;
          try {
            spaces = await (pending ?? ctx.echo!.spaces());
          } catch (err) {
            check(err);
          }

          // The harness entry point is visible but inert and cannot be replaced.
          const entry = (globalThis as Record<string, unknown>).__echoEnter as (...args: unknown[]) => unknown;
          let replaced = false;
          try {
            (globalThis as Record<string, unknown>).__echoEnter = () => "widget";
            replaced = (globalThis as Record<string, unknown>).__echoEnter !== entry;
          } catch {
            replaced = false;
          }
          return {
            foreign: observed.foreign,
            caughtSomething: observed.caught > 0,
            spacesInRealm: spaces === null || Object.getPrototypeOf(spaces) === Array.prototype,
            entryResult: typeof entry === "function" ? String(entry(() => ({ read() {}, render() {} }))) : "missing",
            replaced,
            hostGlobals: ["process", "require", "Buffer", "fetch", "setTimeout"].filter((name) => name in globalThis),
          };
        },
        render(data) { return ui.badge(String(data.foreign), "ok"); },
      });`,
      );
      expect(res.data).toEqual({
        foreign: 0,
        caughtSomething: true,
        spacesInRealm: true,
        entryResult: "undefined",
        replaced: false,
        hostGlobals: [],
      });
    },
  );

  it(
    "applies the CPU budget after an awaited host call and fails a read that can never settle",
    processIntegration,
    async () => {
      const sandbox = new SubprocessWidgetSandbox();
      await expect(
        run(
          sandbox,
          `export default defineWidget({
          async read(ctx) { await ctx.echo!.spaces(); while (true) {} },
          render() { return ui.empty("unreachable"); },
        });`,
        ),
      ).rejects.toThrow(/read\(\) exceeded the 2000ms CPU budget/);

      await expect(
        run(
          sandbox,
          `export default defineWidget({
          read() { return new Promise(() => {}); },
          render() { return ui.empty("unreachable"); },
        });`,
        ),
      ).rejects.toThrow(/never settled/);
    },
  );

  it("limits how many host calls one refresh can make", processIntegration, async () => {
    let calls = 0;
    const bridge: WidgetHostBridge = {
      readEchoState: async () => {
        calls += 1;
        return { spaces: [] };
      },
      readT3State: async () => ({}),
    };
    const res = await run(
      new SubprocessWidgetSandbox(),
      `export default defineWidget({
        async read(ctx) {
          const settled = await Promise.allSettled(Array.from({ length: 300 }, () => ctx.echo!.spaces()));
          const rejected = settled.filter((entry) => entry.status === "rejected") as PromiseRejectedResult[];
          return {
            fulfilled: settled.length - rejected.length,
            rejected: rejected.length,
            reason: String(rejected[0]?.reason?.message ?? ""),
          };
        },
        render() { return ui.empty("done"); },
      });`,
      { bridge },
    );
    expect(res.data).toEqual({
      fulfilled: 256,
      rejected: 44,
      reason: "Widget exceeded the limit of 256 host calls per refresh.",
    });
    expect(calls).toBe(256);
  });

  it(
    "does not tell a widget what a blocked host resolves to, and rejects unsafe request headers",
    processIntegration,
    async () => {
      let fetched = 0;
      const sandbox = new SubprocessWidgetSandbox({
        httpFetcher: async () => {
          fetched += 1;
          return { status: 200, ok: true, text: "{}" };
        },
      });
      const res = await run(
        sandbox,
        `export default defineWidget({
        async read(ctx) {
          const attempt = async (url: string, headers?: Record<string, string>) => {
            try {
              await ctx.http!.get(url, headers);
              return "allowed";
            } catch (err) {
              return String((err as Error).message);
            }
          };
          return {
            loopback: await attempt("https://127.0.0.1/admin"),
            undeclared: await attempt("https://other.example/data"),
            hostHeader: await attempt("https://93.184.216.34/ok", { Host: "internal.example" }),
            splitHeader: await attempt("https://93.184.216.34/ok", { "x-note": "a\\r\\nx-injected: 1" }),
            plain: await attempt("https://93.184.216.34/ok", { "x-note": "fine" }),
          };
        },
        render() { return ui.empty("done"); },
      });`,
        { capabilities: { http: ["https://127.0.0.1", "https://93.184.216.34"] } },
      );
      expect(res.data).toEqual({
        loopback: "HTTP request blocked by SSRF protection.",
        undeclared:
          'HTTP request to "https://other.example" is not declared in approved capabilities.http.',
        hostHeader: 'HTTP header "host" cannot be set by a widget.',
        splitHeader: 'Invalid value for HTTP header "x-note".',
        plain: "allowed",
      });
      expect(fetched).toBe(1);

      expect(() => sanitizeWidgetRequestHeaders({ "Transfer-Encoding": "chunked" })).toThrow(
        WidgetHostCallError,
      );
      expect(() => sanitizeWidgetRequestHeaders(["a"])).toThrow(WidgetHostCallError);
      expect(sanitizeWidgetRequestHeaders({ Authorization: "Bearer x" })).toEqual({
        authorization: "Bearer x",
      });
    },
  );

  it("pins requests to the addresses that passed the SSRF check", async () => {
    const publicLookup = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];
    const target = await resolveAllowedHttpTarget(
      "https://widgets.example/api/items",
      ["https://widgets.example/api"],
      publicLookup,
    );
    expect(target.addresses).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);

    // One private answer among public ones is enough to refuse the host.
    await expect(
      resolveAllowedHttpTarget(
        "https://widgets.example/api",
        ["https://widgets.example"],
        async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.7", family: 4 },
        ],
      ),
    ).rejects.toThrow(/SSRF protection blocked/);
    await expect(
      resolveAllowedHttpTarget(
        "https://user:secret@widgets.example/",
        ["https://widgets.example"],
        publicLookup,
      ),
    ).rejects.toThrow(/must not contain credentials/);
    await expect(
      resolveAllowedHttpTarget(
        "https://widgets.example/",
        ["https://widgets.example"],
        async () => {
          throw new Error("resolver detail that stays on the host");
        },
      ),
    ).rejects.toThrow(/^DNS lookup failed for widgets\.example$/);

    // The client connects to the pinned address and never resolves the name itself:
    // this hostname does not exist, and the request still reaches the local test server.
    const requests: Array<string> = [];
    const server = NodeHttp.createServer((req, res) => {
      requests.push(`${req.headers.host ?? ""} ${req.url ?? ""}`);
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "/elsewhere" }).end();
      } else if (req.url === "/large") {
        res.writeHead(200).end("x".repeat(4_096));
      } else {
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.close());
    const { port } = server.address() as { readonly port: number };
    const pinned = [{ address: "127.0.0.1", family: 4 as const }];
    const get = (path: string, maxBytes?: number) =>
      fetchPinnedHttp(
        new URL(`http://pinned-host.invalid:${port}${path}`),
        {},
        AbortSignal.timeout(5_000),
        pinned,
        maxBytes,
      );

    await expect(get("/data")).resolves.toEqual({ status: 200, ok: true, text: '{"ok":true}' });
    await expect(get("/redirect")).rejects.toThrow(/redirects are not followed/);
    await expect(get("/large", 1_024)).rejects.toThrow(/exceeded widget data limit/);
    expect(requests).toEqual([
      `pinned-host.invalid:${port} /data`,
      `pinned-host.invalid:${port} /redirect`,
      `pinned-host.invalid:${port} /large`,
    ]);
    await expect(
      fetchPinnedHttp(new URL("http://pinned-host.invalid/"), {}, AbortSignal.timeout(1_000), []),
    ).rejects.toThrow(/no permitted address/);
  });
});
