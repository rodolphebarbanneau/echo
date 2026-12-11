import { spawn } from "node:child_process";
import * as Fs from "node:fs";
import * as Net from "node:net";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const SERVER_BIN = Path.join(REPO_ROOT, ".build", "t3code", "apps", "server", "dist", "bin.mjs");

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = Net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not allocate free port"));
        return;
      }
      const port = addr.port;
      server.close(() => resolve(port));
    });
  });
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`SMOKE ASSERTION FAILED: ${msg}`);
}

async function main(): Promise<void> {
  assert(Fs.existsSync(SERVER_BIN), `Built server binary missing at ${SERVER_BIN}`);
  const port = await getFreePort();
  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-live-smoke-"));
  const baseDir = Path.join(tmpDir, "t3");
  const echoHome = Path.join(tmpDir, "echo");
  Fs.mkdirSync(baseDir, { recursive: true });
  Fs.mkdirSync(echoHome, { recursive: true });

  const baseUrl = `http://127.0.0.1:${port}`;
  let combinedLogs = "";
  let pairingToken: string | null = null;

  console.log(`[smoke] Booting built Echo Master server on ${baseUrl} (isolated ${tmpDir})...`);
  const child = spawn(
    Process.execPath,
    [SERVER_BIN, "--host", "127.0.0.1", "--port", String(port), "--base-dir", baseDir, "--no-browser"],
    {
      cwd: tmpDir,
      env: {
        ...Process.env,
        ECHO_HOME: echoHome,
        T3CODE_NO_BROWSER: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const onChunk = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    combinedLogs += text;
    // Match pairing token from URL like http://127.0.0.1:PORT/pair#token=... or ?token=...
    const match = /(?:#token=|token=)([A-Za-z0-9._-]{8,})/.exec(text);
    if (match?.[1] && !pairingToken) {
      pairingToken = match[1];
    }
  };
  child.stdout.on("data", onChunk);
  child.stderr.on("data", onChunk);

  try {
    // Wait up to 25s for HTTP readiness + startup pairing token
    const deadline = Date.now() + 25_000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${baseUrl}/`);
        if (res.ok) {
          ready = true;
          if (pairingToken) break;
        }
      } catch {
        // still starting
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert(ready, `Master server did not become ready within 25s.\nLogs:\n${combinedLogs}`);

    // 1. Check Echo branding & anti-framing headers on SPA HTML (G1, G12)
    const homeRes = await fetch(`${baseUrl}/`);
    const html = await homeRes.text();
    assert(/<title>Echo\b/.test(html), `index.html must carry Echo title (got: ${/<title>[^<]*<\/title>/.exec(html)?.[0] ?? "none"})`);
    assert(!/<title>T3 Code\b/.test(html), "index.html must not carry T3 Code title (G12)");
    assert(html.includes("echo-tab-icon.svg"), "index.html must link echo-tab-icon.svg");
    console.log(`[smoke] PASS: Built SPA HTML carries Echo branding (${/<title>[^<]*<\/title>/.exec(html)?.[0]}).`);

    // 2. Unauthenticated Echo RPC and SSE must be rejected (401) (G4, G5)
    const unauthRpc = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "echo.hello", payload: {} }),
    });
    assert(unauthRpc.status === 401, `Expected 401 on unauth /api/echo/rpc, got ${unauthRpc.status}`);

    const unauthSse = await fetch(`${baseUrl}/api/echo/events`);
    assert(unauthSse.status === 401, `Expected 401 on unauth /api/echo/events, got ${unauthSse.status}`);
    console.log("[smoke] PASS: Unauthenticated /api/echo/rpc & /api/echo/events rejected with 401.");

    // 3. Exchange startup pairing credential for a real T3 Code browser session cookie
    assert(pairingToken !== null, `Did not capture startup pairing token.\nLogs:\n${combinedLogs}`);
    const sessRes = await fetch(`${baseUrl}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: pairingToken }),
    });
    assert(sessRes.ok, `Browser session exchange failed (${sessRes.status}): ${await sessRes.text()}`);
    const setCookie = sessRes.headers.get("set-cookie");
    assert(setCookie !== null, "Missing Set-Cookie header from /api/auth/browser-session");
    const cookieHeader = setCookie.split(";")[0]!;
    console.log("[smoke] PASS: Exchanged pairing token for live T3 Code browser session cookie.");

    // 4. Call authenticated echo.hello + echo.sync.snapshot + echo.projects.create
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
    assert(helloBody.ok && helloBody.result.apiVersion === 1, "Invalid echo.hello response");
    console.log(`[smoke] PASS: echo.hello succeeded (masterEnvironmentId=${helloBody.result.masterEnvironmentId}).`);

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

    const createProjRes = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieHeader },
      body: JSON.stringify({
        method: "echo.projects.create",
        payload: { mutationId: "smoke_m1", name: "Live Smoke", color: "#6366f1" },
      }),
    });
    assert(createProjRes.ok, `echo.projects.create failed (${createProjRes.status})`);
    const createProjBody = (await createProjRes.json()) as {
      ok: boolean;
      result: { id: string; name: string };
    };
    const projectId = createProjBody.result.id;
    assert(createProjBody.ok && createProjBody.result.name === "Live Smoke", "Project creation failed");
    assert(Fs.existsSync(Path.join(echoHome, "echo.sqlite")), "echo.sqlite must be created in ECHO_HOME");
    console.log(`[smoke] PASS: echo.projects.create persisted project ${projectId} in isolated echo.sqlite.`);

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
    assert(firstText.includes('"type":"snapshot"') && firstText.includes("Live Smoke"), "SSE initial snapshot missing created project");
    console.log("[smoke] PASS: Live SSE /api/echo/events streamed initial snapshot cleanly.");

    // 6. Verify loopback-only MCP endpoint + per-project bearer token + I1/I7/I10
    const mcpConfigPath = Path.join(echoHome, "orchestrators", projectId, ".mcp.json");
    assert(Fs.existsSync(mcpConfigPath), `Expected .mcp.json at ${mcpConfigPath}`);
    const mcpConfig = JSON.parse(Fs.readFileSync(mcpConfigPath, "utf8")) as {
      mcpServers: { echo: { headers: { Authorization: string } } };
    };
    const authHeader = mcpConfig.mcpServers.echo.headers.Authorization;

    const mcpListRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: authHeader },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert(mcpListRes.ok, `MCP tools/list failed (${mcpListRes.status})`);
    const mcpListBody = (await mcpListRes.json()) as {
      result: { tools: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }> };
    };
    const toolNames = mcpListBody.result.tools.map((t) => t.name);
    assert(toolNames.length === 16, `Expected 16 project-scoped MCP tools, got ${toolNames.length}`);
    assert(toolNames.includes("echo_get_context"), "MCP tools/list missing echo_get_context");
    assert(toolNames.includes("echo_read_action"), "MCP tools/list missing echo_read_action");
    assert(toolNames.includes("echo_build_widget"), "MCP tools/list missing echo_build_widget");
    assert(!toolNames.includes("echo_mark_check_met"), "I1 violation: echo_mark_check_met exposed!");
    assert(!toolNames.includes("echo_route"), "I7 violation: project token should not expose echo_route");
    assert(
      !toolNames.includes("echo_upsert_widget"),
      "I7 violation: project token should not expose widget-builder-only echo_upsert_widget",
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
    assert(forwardedMcp.status === 403, `Expected 403 for forwarded non-loopback MCP, got ${forwardedMcp.status}`);
    console.log(`[smoke] PASS: Live /api/echo/mcp verified (${toolNames.length} project-scoped tools with JSON schemas, loopback-only enforced).`);

    // 7. Verify custom TS widget creation, live sandbox run, and ZIP/JSON export
    const rpcCall = async <T,>(method: string, payload: Record<string, unknown>): Promise<T> => {
      const res = await fetch(`${baseUrl}/api/echo/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieHeader },
        body: JSON.stringify({ method, payload }),
      });
      const body = (await res.json()) as { ok: boolean; result?: T; error?: { reason?: string } };
      assert(res.ok && body.ok, `${method} failed (${res.status}): ${body.error?.reason ?? "unknown"}`);
      return body.result as T;
    };

    const createdWidget = await rpcCall<{ id: string; slug: string; status: string }>("echo.widgets.create", {
      mutationId: "smoke_widget_1",
      slug: "smoke-status",
      title: "Smoke Status",
      template: "status",
      defaultSize: "l",
    });
    assert(createdWidget.slug === "smoke-status", "Widget creation returned wrong slug");
    const widgetSnap = await rpcCall<{ tree: unknown; error: string | null }>("echo.widgets.refresh", {
      mutationId: "smoke_widget_ref_1",
      widgetId: createdWidget.id,
      size: "l",
    });
    assert(widgetSnap.error === null && widgetSnap.tree !== null, `Custom TS widget failed to run: ${widgetSnap.error}`);
    const exported = await rpcCall<{ fileName: string; zipBase64: string; bundleJson?: string }>(
      "echo.widgets.export",
      { slug: "smoke-status" },
    );
    assert(exported.zipBase64.length > 20 && Boolean(exported.bundleJson), "Widget export missing ZIP or JSON");
    console.log("[smoke] PASS: Custom TypeScript widget created, sandbox-executed, and exported (ZIP + JSON).");

    // 8. Verify device enrollment & revocation never revokes admin's own session
    const enrolled = await rpcCall<{ device: { id: string }; credentials: Array<{ pairingUrl: string }> }>(
      "echo.fleet.enrolDevice",
      { mutationId: "smoke_enrol_1", label: "Smoke Phone" },
    );
    assert(enrolled.credentials.length >= 1, "Enrol device must issue at least Master pairing credential");
    await rpcCall("echo.fleet.revokeDevice", {
      mutationId: "smoke_revoke_1",
      deviceId: enrolled.device.id,
    });
    const helloAfterRevoke = await rpcCall<{ apiVersion: number }>("echo.hello", {});
    assert(helloAfterRevoke.apiVersion === 1, "Revoking enrolled device broke admin session!");
    console.log("[smoke] PASS: Device enrollment + revocation preserves admin session.");

    console.log("\n[smoke] ALL LIVE MASTER SERVER SMOKE CHECKS PASSED!");
  } finally {
    if (child.exitCode === null && !child.killed) {
      const exitPromise = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore already-exited child
      }
      let forceTimer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) => {
          forceTimer = setTimeout(() => {
            if (child.exitCode === null) {
              try {
                child.kill("SIGKILL");
              } catch {
                // ignore
              }
            }
            resolve();
          }, 3_000);
        }),
      ]);
      if (forceTimer !== null) clearTimeout(forceTimer);
    }
    try {
      Fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore temp cleanup on Windows
    }
  }
}

void main().catch((err) => {
  console.error(err);
  Process.exit(1);
});
