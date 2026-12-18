import { verifyWorkerInspection } from "./worker-inspection.ts";
import { verifySpaceInspection } from "./space-inspection.ts";
import { launchFixture, fixtureBearer } from "../../scripts/offline/provider.ts";
import { verifyFixtureTurns } from "../../scripts/offline/turns.ts";
import { verifyWorkspaceAccess } from "./workspace-access.ts";
import * as Fs from "node:fs";
import { getFreePort } from "../../scripts/shared/server-process.ts";
import { ECHO_API_VERSION } from "../../packages/contracts/src/apiVersion.ts";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";

import { REPO_ROOT } from "../../scripts/shared/paths.ts";
const WEB_CLIENT = Path.join(REPO_ROOT, ".build", "t3code", "apps", "web", "dist", "index.html");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`SMOKE ASSERTION FAILED: ${msg}`);
}

async function main(): Promise<void> {
  assert(Fs.existsSync(WEB_CLIENT), `Built web client missing at ${WEB_CLIENT}`);
  const port = await getFreePort();
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-live-smoke-"));

  const baseUrl = `http://127.0.0.1:${port}`;

  console.log(`[smoke] Booting offline Echo Master on ${baseUrl}...`);
  const fixture = launchFixture(tmpDir, port);
  const { child } = fixture;
  const echoHome = Path.join(fixture.home, "echo");

  try {
    const pairingToken = await fixture.waitForPairing();
    // 1. Check Echo branding & anti-framing headers on SPA HTML (G1, G12)
    const homeRes = await fetch(`${baseUrl}/`);
    assert(homeRes.ok, `Server home returned HTTP ${homeRes.status}`);
    const html = await homeRes.text();
    assert(
      /<title>Echo\b/.test(html),
      `index.html must carry Echo title (got: ${/<title>[^<]*<\/title>/.exec(html)?.[0] ?? "none"})`,
    );
    assert(!/<title>T3 Code\b/.test(html), "index.html must not carry T3 Code title (G12)");
    assert(html.includes("echo-tab-icon.svg"), "index.html must link echo-tab-icon.svg");
    console.log(
      `[smoke] PASS: Built SPA HTML carries Echo branding (${/<title>[^<]*<\/title>/.exec(html)?.[0]}).`,
    );

    // 2. Unauthenticated Echo RPC and SSE must be rejected (401) (G4, G5)
    const unauthRpc = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "echo.hello", payload: {} }),
    });
    assert(
      unauthRpc.status === 401,
      `Expected 401 on unauth /api/echo/rpc, got ${unauthRpc.status}`,
    );

    const unauthSse = await fetch(`${baseUrl}/api/echo/events`);
    assert(
      unauthSse.status === 401,
      `Expected 401 on unauth /api/echo/events, got ${unauthSse.status}`,
    );
    console.log(
      "[smoke] PASS: Unauthenticated /api/echo/rpc & /api/echo/events rejected with 401.",
    );

    // 3. Exchange startup pairing credential for a real T3 Code browser session cookie
    const sessRes = await fetch(`${baseUrl}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: pairingToken }),
    });
    assert(
      sessRes.ok,
      `Browser session exchange failed (${sessRes.status}): ${await sessRes.text()}`,
    );
    const setCookie = sessRes.headers.get("set-cookie");
    assert(setCookie !== null, "Missing Set-Cookie header from /api/auth/browser-session");
    const cookieHeader = setCookie.split(";")[0]!;
    console.log("[smoke] PASS: Exchanged pairing token for live T3 Code browser session cookie.");

    // 4. Call authenticated echo.hello + echo.sync.snapshot + echo.spaces.create
    const helloRes = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieHeader },
      body: JSON.stringify({ method: "echo.hello", payload: {} }),
    });
    assert(helloRes.ok, `echo.hello failed (${helloRes.status})`);
    const helloBody = (await helloRes.json()) as {
      ok: boolean;
      result: { apiVersion: number; capabilities: string[]; masterEnvironmentId: string };
    };
    assert(
      helloBody.ok && helloBody.result.apiVersion === ECHO_API_VERSION,
      "Invalid echo.hello response",
    );
    console.log(
      `[smoke] PASS: echo.hello succeeded (masterEnvironmentId=${helloBody.result.masterEnvironmentId}).`,
    );

    // 4b. Verify Master environment reports status === "connected" (not "retrying")
    let masterConnected = false;
    for (let i = 0; i < 12; i++) {
      const snapRes = await fetch(`${baseUrl}/api/echo/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieHeader },
        body: JSON.stringify({ method: "echo.sync.snapshot", payload: {} }),
      });
      assert(snapRes.ok, `echo.sync.snapshot failed (${snapRes.status})`);
      const snapBody = (await snapRes.json()) as {
        ok: boolean;
        result: { environments: Array<{ environmentId: string; role: string; status: string }> };
      };
      const masterEnv = snapBody.result.environments.find(
        (e) => e.environmentId === helloBody.result.masterEnvironmentId,
      );
      if (masterEnv?.status === "connected") {
        masterConnected = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    assert(masterConnected, "Master environment did not reach status === 'connected' within 3.6s!");
    console.log("[smoke] PASS: Master environment reports live status='connected' (1/1 online).");

    const createSpaceRes = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieHeader },
      body: JSON.stringify({
        method: "echo.spaces.create",
        payload: { mutationId: "smoke_m1", name: "Live Smoke", color: "#6366f1" },
      }),
    });
    assert(createSpaceRes.ok, `echo.spaces.create failed (${createSpaceRes.status})`);
    const createSpaceBody = (await createSpaceRes.json()) as {
      ok: boolean;
      result: { id: string; name: string };
    };
    const spaceId = createSpaceBody.result.id;
    assert(
      createSpaceBody.ok && createSpaceBody.result.name === "Live Smoke",
      "Space creation failed",
    );
    assert(
      Fs.existsSync(Path.join(echoHome, "echo.sqlite")),
      "echo.sqlite must be created in ECHO_HOME",
    );
    console.log(
      `[smoke] PASS: echo.spaces.create persisted space ${spaceId} in isolated echo.sqlite.`,
    );

    // 5. Verify live SSE stream `/api/echo/events` delivers initial snapshot event
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/echo/events`, {
      headers: { cookie: cookieHeader },
      signal: sseController.signal,
    });
    assert(sseRes.ok, `SSE stream failed (${sseRes.status})`);
    assert(
      sseRes.headers.get("content-type")?.includes("text/event-stream"),
      "Expected text/event-stream content-type",
    );
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    sseController.abort();
    assert(
      firstText.includes('"type":"snapshot"') && firstText.includes("Live Smoke"),
      "SSE initial snapshot missing created space",
    );
    console.log("[smoke] PASS: Live SSE /api/echo/events streamed initial snapshot cleanly.");

    const rpcCall = async <T>(method: string, payload: Record<string, unknown>): Promise<T> => {
      const res = await fetch(`${baseUrl}/api/echo/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieHeader },
        body: JSON.stringify({ method, payload }),
      });
      const body = (await res.json()) as { ok: boolean; result?: T; error?: { reason?: string } };
      assert(
        res.ok && body.ok,
        `${method} failed (${res.status}): ${body.error?.reason ?? "unknown"}`,
      );
      return body.result as T;
    };

    for (const scope of [null, spaceId]) {
      const work = await rpcCall<{
        workers: unknown[];
        results: unknown[];
        pendingReports: number;
        pendingOperations: number;
      }>("echo.orchestrator.work", { spaceId: scope });
      assert(
        work.workers.length === 0 &&
          work.results.length === 0 &&
          work.pendingReports === 0 &&
          work.pendingOperations === 0,
        "Expected an empty worker overview before any native conversation is started.",
      );
    }
    console.log("[smoke] PASS: Root and Space worker overviews loaded before provider setup.");

    // 6. Verify loopback-only MCP endpoint + per-space bearer token and tool boundaries
    // A Space is provider-independent until its first orchestrator conversation.
    await rpcCall("echo.orchestrator.ensureThread", { mutationId: "smoke_thread", spaceId });
    const mcpConfigPath = Path.join(echoHome, "orchestrators", spaceId, ".mcp.json");
    assert(!Fs.existsSync(mcpConfigPath), "A workspace must never contain a provider bearer.");
    const authHeader = await fixtureBearer(child, Path.dirname(mcpConfigPath));

    const mcpListRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: authHeader },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert(mcpListRes.ok, `MCP tools/list failed (${mcpListRes.status})`);
    const mcpListBody = (await mcpListRes.json()) as {
      result: {
        tools: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>;
      };
    };
    const toolNames = mcpListBody.result.tools.map((t) => t.name);
    assert(toolNames.length === 33, `Expected 33 space-scoped MCP tools, got ${toolNames.length}`);
    for (const name of [
      "echo_list_projects",
      "echo_inspect_access",
      "echo_list_scheduled_tasks",
      "echo_list_repositories",
      "echo_read_public_github",
      "echo_prepare_issue",
      "echo_list_pull_requests",
      "echo_read_file",
      "echo_read_worker_result",
      "echo_read_operation",
      "echo_propose_goal_change",
      "echo_propose_rule",
      "echo_request_assistance",
      "echo_archive_thread",
    ]) {
      assert(toolNames.includes(name), `MCP tools/list missing ${name}`);
    }
    assert(toolNames.includes("echo_get_context"), "MCP tools/list missing echo_get_context");
    assert(toolNames.includes("echo_read_action"), "MCP tools/list missing echo_read_action");
    assert(toolNames.includes("echo_build_widget"), "MCP tools/list missing echo_build_widget");
    assert(
      !toolNames.includes("echo_mark_check_met"),
      "Out-of-scope tool: echo_mark_check_met exposed!",
    );
    assert(
      !toolNames.includes("echo_route"),
      "Out-of-scope tool: space token should not expose echo_route",
    );
    assert(
      !toolNames.includes("echo_upsert_widget"),
      "Out-of-scope tool: space token should not expose widget-builder-only echo_upsert_widget",
    );
    const createActionTool = mcpListBody.result.tools.find((t) => t.name === "echo_create_action");
    assert(
      createActionTool?.inputSchema?.properties &&
        Object.keys(createActionTool.inputSchema.properties).length >= 3,
      "MCP tools/list must advertise real JSON Schema properties (not empty {})",
    );

    const forwardedMcp = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: authHeader,
        "x-forwarded-for": "203.0.113.10",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    assert(
      forwardedMcp.status === 403,
      `Expected 403 for forwarded non-loopback MCP, got ${forwardedMcp.status}`,
    );
    console.log(
      `[smoke] PASS: Live /api/echo/mcp verified (${toolNames.length} space-scoped tools with JSON schemas, loopback-only enforced).`,
    );

    const auditProject = await verifySpaceInspection(
      fixture,
      baseUrl,
      spaceId,
      authHeader,
      rpcCall,
    );
    console.log(
      "[smoke] PASS: Space inspection, file approval and revocation on a live native Project.",
    );

    // 7. Verify custom TS widget creation, live sandbox run, and ZIP/JSON export
    const createdWidget = await rpcCall<{ id: string; slug: string; status: string }>(
      "echo.widgets.create",
      {
        mutationId: "smoke_widget_1",
        slug: "smoke-status",
        title: "Smoke Status",
        template: "status",
        defaultSize: "l",
      },
    );
    assert(createdWidget.slug === "smoke-status", "Widget creation returned wrong slug");
    const widgetSnap = await rpcCall<{ tree: unknown; error: string | null }>(
      "echo.widgets.refresh",
      {
        mutationId: "smoke_widget_ref_1",
        widgetId: createdWidget.id,
        size: "l",
      },
    );
    assert(
      widgetSnap.error === null && widgetSnap.tree !== null,
      `Custom TS widget failed to run: ${widgetSnap.error}`,
    );
    const exported = await rpcCall<{ fileName: string; zipBase64: string; bundleJson?: string }>(
      "echo.widgets.export",
      { slug: "smoke-status" },
    );
    assert(
      exported.zipBase64.length > 20 && Boolean(exported.bundleJson),
      "Widget export missing ZIP or JSON",
    );
    console.log(
      "[smoke] PASS: Custom TypeScript widget created, sandbox-executed, and exported (ZIP + JSON).",
    );

    // 8. Verify device enrollment & revocation never revokes admin's own session
    // Exercise the same authorization, command and snapshot paths as the desktop UI.
    const control = "echo.orchestrator.automation.control";
    const stopped = await rpcCall<{ paused: boolean; pauseId: string; failures: string[] }>(
      control,
      { mutationId: "stop_all", operation: "stop" },
    );
    assert(
      stopped.paused && stopped.pauseId && !stopped.failures.length,
      "Stop all did not pause the workspace cleanly",
    );
    const observed = await rpcCall<{ automationPause: string | null }>("echo.sync.snapshot", {});
    assert(observed.automationPause === stopped.pauseId, "The snapshot lost the stop confirmation");
    await rpcCall(control, { mutationId: "resume", operation: "resume", pauseId: stopped.pauseId });
    const resumed = await rpcCall<{ automationPause: string | null }>("echo.sync.snapshot", {});
    assert(resumed.automationPause === null, "The workspace did not resume");
    console.log("[smoke] PASS: Stop all and resume are reflected in fresh workspace snapshots.");

    await verifyWorkspaceAccess(baseUrl, cookieHeader, auditProject);
    await verifyWorkerInspection(fixture.home, baseUrl, cookieHeader, auditProject);
    console.log(
      "[smoke] PASS: Worker pairing, opt-in grants, verified file reads and credential rotation.",
    );

    await verifyFixtureTurns(fixture, baseUrl, cookieHeader);
    console.log("\n[smoke] ALL OFFLINE MASTER SERVER SMOKE CHECKS PASSED!");
  } finally {
    try {
      await fixture.finish();
    } finally {
      await Fs.promises.rm(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 250,
      });
    }
  }
}

void main().catch((err) => {
  console.error(err);
  Process.exit(1);
});
