import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

test(
  "service logs never include credentials while explicit pairing stays available",
  { timeout: 90_000 },
  async (t) => {
    const cli = resolve(import.meta.dirname, "../.build/t3code/apps/server/dist/bin.mjs");
    const home = await mkdtemp(join(tmpdir(), "echo-service-"));
    const base = join(home, "t3");
    const env = {
      ...process.env,
      ECHO_HOME: join(home, "echo"),
      CODEX_HOME: join(home, "codex"),
      ECHO_SERVICE: "1",
      ECHO_ENABLED: "1",
      T3CODE_NO_BROWSER: "1",
    };
    const host = "127.0.0.1";
    const socket = createServer().listen(0, host);
    await once(socket, "listening");
    const port = String(socket.address().port);
    const closed = once(socket, "close");
    socket.close();
    await closed;
    const options = { cwd: home, env, windowsHide: true };
    const service = spawn(
      process.execPath,
      [cli, "serve", "--base-dir", base, "--host", host, "--port", port],
      options,
    );
    const exited = once(service, "close");
    t.after(async () => {
      service.kill();
      await exited;
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    let ready = false;
    let credential = false;
    let tail = "";
    const inspect = (chunk) => {
      tail = (tail + chunk).slice(-16384);
      ready ||= tail.includes("Echo server is ready. Run the pair command to connect a device.");
      credential ||= /#token=|Pairing URL:|Token:/i.test(tail);
    };
    service.stdout.on("data", inspect);
    service.stderr.on("data", inspect);
    const deadline = Date.now() + 50_000;
    while (!ready && !credential && service.exitCode === null && Date.now() < deadline)
      await sleep(100);
    assert.equal(credential, false);
    assert.ok(ready, "Service did not announce readiness");
    const response = await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(8_000) });
    assert.equal(response.status, 200);
    await response.body?.cancel();
    const result = await promisify(execFile)(process.execPath, [cli, "pair", "--base-dir", base], {
      ...options,
      timeout: 25_000,
    }).catch(() => {
      throw new Error("Explicit pairing command failed");
    });
    assert.ok(result.stdout.includes("#token="));
    assert.equal(credential, false);
  },
);
