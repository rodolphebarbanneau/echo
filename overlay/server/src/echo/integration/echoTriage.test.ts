import { expect, it } from "vite-plus/test";
import { buildTriageContext, buildTriageSeedPrompt } from "../../triage/triagePrompt.ts";
import { ECHO_TRIAGE_PLAYBOOK } from "./echoTriage.ts";

it("seeds Echo triage with local instructions and preserves the supplied context path", () => {
  const contextFilePath = "/data/T3 Code/context.md";
  const prompt = buildTriageSeedPrompt({
    entry: { kind: "app", client: "Echo" },
    contextFilePath,
  });
  expect(prompt).toContain(contextFilePath);
  expect(prompt).toContain("from the Echo app");
  expect(prompt.endsWith(ECHO_TRIAGE_PLAYBOOK)).toBe(true);
  expect(prompt).toContain("https://github.com/rodolphebarbanneau/echo/issues/new");
  expect(prompt).toContain("explicit permission before sharing");
  expect(prompt).not.toMatch(/pingdotgg|via-triage|PLAYBOOK\.md|# T3 Code triage/u);
});

it("keeps client metadata intact in the Echo triage context", () => {
  const context = buildTriageContext({
    generatedAt: "2026-01-01",
    entry: { kind: "app", client: "T3 Code client" },
    os: "Linux",
    nodeVersion: "v24",
    server: "running",
    paths: {
      stateDir: "/state",
      dbPath: "/db",
      settingsPath: "/settings",
      logsDir: "/logs",
      serviceLogPath: "/service",
      desktopBackendLogGlob: "/desktop/*",
      relayClientLogPath: "/relay",
      serverTracePath: "/trace",
      providerEventLogPath: "/events",
      terminalLogsDir: "/terminal",
      providerStatusCacheDir: "/cache",
      secretsDir: "/secrets",
      sourceCacheDir: "/source",
    },
  });
  expect(context).toContain("# Echo triage context");
  expect(context).toContain("- Started from: T3 Code client");
  expect(context).toContain("## This session runs inside Echo");
  expect(context).toContain("- Repo: https://github.com/rodolphebarbanneau/echo");
  expect(context).not.toContain("pingdotgg/t3code");
});
