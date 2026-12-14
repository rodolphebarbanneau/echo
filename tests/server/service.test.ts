import assert from "node:assert/strict";
import { launchFixture } from "../../scripts/offline/provider.ts";
import { getFreePort } from "../../scripts/shared/server-process.ts";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

test(
  "service logs never include credentials while explicit pairing stays available",
  { timeout: 210_000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "echo-service-"));
    const host = "127.0.0.1";
    const port = await getFreePort();
    const fixture = launchFixture(home, port, "service");
    const { child: service } = fixture;
    t.after(async () => {
      try {
        await fixture.finish();
      } finally {
        await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    });
    let ready = false;
    let credential = false;
    const inspect = () => {
      let tail = "";
      return (chunk: Buffer | string) => {
        tail = (tail + chunk).slice(-16384);
        ready ||= tail.includes("Echo server is ready. Run the pair command to connect a device.");
        credential ||= /#token=|Pairing URL:|Token:/i.test(tail);
      };
    };
    assert(service.stdout && service.stderr);
    service.stdout.on("data", inspect());
    service.stderr.on("data", inspect());
    // Both invocations import the native server from source. Use the same
    // cold-start budget as the Master launch in server-process.ts.
    const deadline = Date.now() + 90_000;
    while (!ready && !credential && service.exitCode === null && Date.now() < deadline)
      await sleep(100);
    assert.equal(credential, false);
    assert.ok(ready, "Service did not announce readiness");
    const response = await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(8_000) });
    assert.equal(response.status, 200);
    await response.body?.cancel();
    fixture.assertIsolated();
    const pair = launchFixture(home, port, "pair");
    let paired = false;
    try {
      assert(pair.child.stdout);
      let prefix = "";
      pair.child.stdout.on("data", (chunk: Buffer | string) => {
        const text = prefix + chunk;
        paired ||= text.includes("#token=");
        prefix = text.slice(1 - "#token=".length);
      });
      const [code] = await once(pair.child, "close", { signal: AbortSignal.timeout(90_000) });
      assert.equal(code, 0, "Explicit pairing command failed");
      assert.ok(paired);
    } finally {
      await pair.finish();
    }
    assert.equal(credential, false);
  },
);
