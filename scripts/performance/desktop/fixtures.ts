import assert from "node:assert/strict";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import type { DesktopBridge } from "../../../.build/t3code/packages/contracts/src/ipc.ts";

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}

export async function waitForDistinctBackends(page: Page, expectedIds: readonly string[]) {
  await page.waitForFunction(
    (count) => {
      const local = window.desktopBridge!.getLocalEnvironmentBootstraps();
      return (
        local.length === count &&
        local.every((h) => h.httpBaseUrl && h.bootstrapToken) &&
        new Set(local.map((h) => h.httpBaseUrl)).size === count
      );
    },
    expectedIds.length,
    { timeout: 45_000 },
  );
  const bootstraps = await page.evaluate(() =>
    window.desktopBridge!.getLocalEnvironmentBootstraps().map((h) => ({
      id: h.id,
      url: h.httpBaseUrl!,
      token: h.bootstrapToken!,
    })),
  );
  assert.deepEqual(
    new Set(bootstraps.map((b) => b.id)),
    new Set(expectedIds.map((id) => "echo:" + id)),
  );
  for (const host of bootstraps) {
    const wellKnown = new URL("/.well-known/t3/environment", host.url);
    assert.equal(wellKnown.hostname, "127.0.0.1");
    const response = await fetch(wellKnown, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    assert(response.ok, `Backend health check failed for ${host.id}`);
    assert.equal(host.id, "echo:" + (await response.json()).environmentId);
  }
  return bootstraps;
}

/**
 * Seed realistic Spaces, Boards, and Goals directly into each local loopback backend
 * so workspace switching benchmarks populated Boards & Orbit canvases rather than empty states.
 */
export async function seedLocalWorkspace(
  baseUrl: string,
  bootstrapToken: string,
  prefix: string,
): Promise<{ seeded: boolean; authMethod: string; spaces: number; goals: number; boards: number }> {
  const url = new URL(baseUrl);
  assert.equal(url.hostname, "127.0.0.1");
  let headers: Record<string, string> = { "content-type": "application/json" };
  let authMethod = "none";

  const tokenRes = await fetch(`${baseUrl}/api/auth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential: bootstrapToken }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (tokenRes?.ok) {
    const tokenBody = (await tokenRes.json()) as { accessToken?: string; token?: string };
    const bearer = tokenBody.accessToken ?? tokenBody.token;
    if (bearer) {
      headers = { "content-type": "application/json", authorization: `Bearer ${bearer}` };
      authMethod = "oauth-token";
    }
  }
  if (authMethod === "none") {
    const sessionRes = await fetch(`${baseUrl}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: bootstrapToken }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (sessionRes?.ok) {
      const cookies = sessionRes.headers
        .getSetCookie()
        .map((c) => c.split(";", 1)[0]!)
        .join("; ");
      headers = { "content-type": "application/json", cookie: cookies };
      authMethod = "browser-session";
    }
  }
  if (authMethod === "none") {
    headers = { "content-type": "application/json", authorization: `Bearer ${bootstrapToken}` };
    authMethod = "direct-bearer";
  }

  let seq = 0;
  const rpc = async <T = unknown>(method: string, payload: Record<string, unknown>) => {
    const res = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        method,
        payload: { mutationId: `desktop_bench_${prefix}_${Date.now()}_${++seq}`, ...payload },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T };
    if (!res.ok || !body.ok) return null;
    return body.result as T;
  };

  const defs = [
    { name: `${prefix} Core`, color: "#3d7bff" },
    { name: `${prefix} Runtime`, color: "#2dd4bf" },
    { name: `${prefix} Platform`, color: "#a855f7" },
    { name: `${prefix} Quality`, color: "#f97316" },
  ];
  let spaces = 0;
  let goals = 0;
  let boards = 0;
  for (const def of defs) {
    const space = await rpc<{ id: string }>("echo.spaces.create", {
      name: def.name,
      color: def.color,
    });
    if (!space) return { seeded: false, authMethod, spaces, goals, boards };
    spaces += 1;
    await rpc("echo.boards.initialize", { spaceId: space.id, template: "default" });
    boards += 1;
    const goal = await rpc<{ id: string }>("echo.goals.create", {
      spaceId: space.id,
      title: `${def.name} beta readiness milestone`,
      closeMode: "all_checks",
      loopEnabled: false,
    });
    if (goal) {
      goals += 1;
      await rpc("echo.checks.create", {
        goalId: goal.id,
        text: `Verify ${def.name} performance budgets`,
        decider: "human",
      });
      await rpc("echo.checks.create", {
        goalId: goal.id,
        text: `Verify ${def.name} stability checks`,
        decider: "human",
      });
    }
  }
  await rpc("echo.boards.create", {
    spaceId: null,
    slug: "operations",
    title: "Operations",
  });
  boards += 1;
  return { seeded: true, authMethod, spaces, goals, boards };
}
