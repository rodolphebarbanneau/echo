import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { test, type TestContext } from "node:test";
import type { launchFixture } from "../offline/provider.ts";
import { seedClassic } from "./classic.ts";
import { demoRecords } from "./dataset.ts";
import { createDemoClient } from "../offline/client.ts";
import { REPO_ROOT } from "../shared/paths.ts";
import { prepareDemoRoot, seedAndPairDemo, seededDemoScenario } from "./workspace.ts";

type Fixture = ReturnType<typeof launchFixture>;

function temporaryHome(t: TestContext) {
  const parent = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-demo-test-"));
  t.after(() => Fs.rmSync(parent, { recursive: true, force: true }));
  return parent;
}

test("restarting or refreshing the demo retains native projects and unrelated files", (t) => {
  const parent = temporaryHome(t);
  const root = prepareDemoRoot(Path.join(parent, "demo"), false);
  const repo = Path.join(root, "t3", "projects", "test");
  Fs.mkdirSync(repo, { recursive: true });
  const file = Path.join(repo, "uncommitted.txt");
  Fs.writeFileSync(file, "work");
  assert.equal(prepareDemoRoot(root, false), root);
  const fresh = prepareDemoRoot(root, true);
  assert.notEqual(fresh, root);
  assert.deepEqual(Fs.readdirSync(fresh), []);
  assert.equal(Fs.readFileSync(file, "utf8"), "work");
});

test("a missing marker, a classic timestamp and a story marker select distinct scenarios", (t) => {
  const home = temporaryHome(t);
  const marker = Path.join(home, ".demo-seeded");
  const instant = "2026-01-02T03:04:05.000Z";
  assert.equal(seededDemoScenario(home), null);
  Fs.writeFileSync(marker, instant);
  assert.equal(seededDemoScenario(home), "classic");
  Fs.writeFileSync(marker, "story " + instant);
  assert.equal(seededDemoScenario(home), "story");
  assert.equal(seededDemoScenario(prepareDemoRoot(home, true)), null);
});

test("reopening a story pairs the browser without seeding over the existing data", async (t) => {
  const home = temporaryHome(t);
  Fs.writeFileSync(Path.join(home, ".demo-seeded"), "story 2026-01-02T03:04:05.000Z");
  let isolated = false;
  const fixture = {
    waitForPairing: async () => "startup",
    assertIsolated: () => {
      isolated = true;
    },
  } as Fixture;
  const base = "http://127.0.0.1:4774";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "POST");
    if (url === base + "/api/auth/browser-session") {
      assert.deepEqual(JSON.parse(String(init.body)), { credential: "startup" });
      return new Response(null, {
        headers: [
          ["set-cookie", "session=abc; HttpOnly"],
          ["set-cookie", "user=demo; Path=/"],
        ],
      });
    }
    assert.equal(url, base + "/api/auth/pairing-token");
    assert.ok(isolated);
    assert.equal(new Headers(init.headers).get("cookie"), "session=abc; user=demo");
    return Response.json({ credential: "fresh" });
  });
  const result = await seedAndPairDemo(fixture, home, 4774, { scenario: "classic" });
  assert.equal(result.browserLaunchUrl, base + "/pair#token=fresh");
  assert.equal(result.story, null);
  assert.equal(seededDemoScenario(home), "story");
});

test("failed authentication leaves a new workspace unseeded", async (t) => {
  const home = temporaryHome(t);
  const fixture = { waitForPairing: async () => "startup" } as Fixture;
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  await assert.rejects(seedAndPairDemo(fixture, home, 4774), /Failed to authenticate.*401/u);
  assert.equal(seededDemoScenario(home), null);
});

test("new demo Spaces use local PNGs, Lucide icons and monograms without losing descriptions", async (t) => {
  const icons: Record<string, unknown> = {};
  const images: Record<string, string> = {};
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { method, payload } = JSON.parse(String(init.body));
    if (method === "echo.spaces.create") {
      assert.equal(payload.description, "A story description");
      assert.equal(payload.icon, undefined);
      return Response.json({ ok: true, result: { id: payload.name } });
    }
    if (method === "echo.spaces.setImage") images[payload.spaceId] = payload.pngBase64;
    else {
      assert.equal(method, "echo.spaces.update");
      icons[payload.spaceId] = payload.icon;
    }
    return Response.json({ ok: true, result: { id: payload.spaceId } });
  });
  const { space } = demoRecords(createDemoClient("http://127.0.0.1:4774", "session=demo"));
  for (const key of ["loftline", "kestrel", "atlas", "northstar", "vesper", "harbor"] as const) {
    await space(key, "A story description");
  }
  assert.deepEqual(icons, {
    Kestrel: { kind: "lucide", name: "rocket", color: "blue" },
    "Atlas API": { kind: "monogram", text: "AT", color: "purple" },
    Vesper: { kind: "lucide", name: "moon", color: "amber" },
    "Harbor Docs": { kind: "monogram", text: "HD", color: "emerald" },
  });
  assert.deepEqual(Object.keys(images), ["Loftline", "Northstar"]);
  for (const [name, data] of Object.entries(images)) {
    const file = Path.join(REPO_ROOT, "assets", "demo", name.toLowerCase() + ".png");
    assert.ok(Buffer.from(data, "base64").equals(Fs.readFileSync(file)), name);
  }
});

test("the classic dataset links each action to its own Space and keeps the decision history", async (t) => {
  const checks = new Map<string, string>();
  const goals = new Map<string, string>();
  const actions = new Set<string>();
  const history: string[] = [];
  let sequence = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { method, payload, params } = JSON.parse(String(init.body));
    const id = "record-" + ++sequence;
    const headers = new Headers(init.headers);
    if (url.endsWith("/rpc")) {
      assert.equal(headers.get("cookie"), "session=demo");
      if (method === "echo.goals.create") goals.set(id, payload.spaceId);
      if (method === "echo.checks.create") checks.set(id, payload.goalId);
      if (method.startsWith("echo.actions.")) {
        assert.ok(actions.has(payload.actionId));
        history.push(method);
      }
      return Response.json({ ok: true, result: { id } });
    }
    assert.ok(url.endsWith("/mcp"));
    assert.equal(params.name, "echo_create_action");
    const { checkId } = params.arguments;
    if (checkId) {
      const goalId = checks.get(checkId);
      assert.ok(goalId);
      assert.equal(headers.get("authorization"), "lease-" + goals.get(goalId));
    }
    actions.add(id);
    return Response.json({ result: { structuredContent: { actionId: id } } });
  });

  const client = createDemoClient("http://127.0.0.1:4774", "session=demo");
  const summary = await seedClassic(client, async (id) => "lease-" + id);
  assert.deepEqual(summary, { spaces: 6, goals: 6, actions: 12 });
  assert.equal(checks.size, 14);
  assert.deepEqual(history, [
    "echo.actions.snooze",
    "echo.actions.snooze",
    "echo.actions.resolve",
    "echo.actions.resolve",
    "echo.actions.dismiss",
  ]);
});
