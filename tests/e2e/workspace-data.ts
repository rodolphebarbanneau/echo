/** Workspace content the scenarios create through the live RPC and MCP endpoints. */
import * as Fs from "node:fs";
import * as Path from "node:path";
import { fixtureBearer } from "../../scripts/offline/provider.ts";
import { assert, type E2eSession } from "./support.ts";

/** The Loftline Space with its Goal, check, rule and custom widget. */
export type SeededWorkspace = Awaited<ReturnType<typeof seedLoftlineWorkspace>>;
/** Two further Spaces and the Loftline Action that Orbit and the Actions panel build on. */
export type OrbitWorkspace = Awaited<ReturnType<typeof seedOrbitWorkspace>>;

export async function seedLoftlineWorkspace({ page }: E2eSession) {
  // 6. Create real Space, Goal, Check, Manual Rule, and Custom TS Widget via live RPC
  const seeded = await page.eval<{
    spaceId: string;
    goalId: string;
    checkId: string;
    ruleId: string;
    widgetSlug: string;
    exportHasZip: boolean;
    exportHasJson: boolean;
    importPreviewOk: boolean;
  }>(`(async () => {
    const rpc = async (method, payload) => {
      const res = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, payload }),
      });
      const body = await res.json();
      if (!body.ok) throw new Error(method + ' failed: ' + JSON.stringify(body.error));
      return body.result;
    };
    const mut = (id) => ({ mutationId: 'e2e_' + id + '_' + Date.now() });
    const space = await rpc('echo.spaces.create', {
      ...mut('space'),
      name: 'Loftline',
      color: '#2dd4bf',
    });
    const goal = await rpc('echo.goals.create', {
      ...mut('goal'),
      spaceId: space.id,
      title: 'Viewer review: every finding fixed',
      closeMode: 'all_checks',
      loopEnabled: true,
      loopSchedule: '0 */2 * * *',
    });
    const check = await rpc('echo.checks.create', {
      ...mut('chk'),
      goalId: goal.id,
      text: 'Per-frame render regression suite green',
      decider: 'human',
    });
    await rpc('echo.checks.update', {
      ...mut('chk_upd'),
      checkId: check.id,
      text: 'Per-frame render suite passes under 16ms',
    });
    const rule = await rpc('echo.rules.create', {
      ...mut('rule'),
      spaceId: space.id,
      text: 'Always run typecheck before proposing a merge',
    });
    const widget = await rpc('echo.widgets.create', {
      ...mut('widget'),
      slug: 'release-pulse',
      title: 'Release pulse',
      description: 'Live space and goal readiness summary',
      template: 'status',
      defaultSize: 'l',
    });
    const exported = await rpc('echo.widgets.export', { slug: widget.slug });
    const preview = await rpc('echo.widgets.previewImport', { jsonBundle: exported.bundleJson });
    return {
      spaceId: space.id,
      goalId: goal.id,
      checkId: check.id,
      ruleId: rule.id,
      widgetSlug: widget.slug,
      exportHasZip: typeof exported.zipBase64 === 'string' && exported.zipBase64.length > 20,
      exportHasJson: typeof exported.bundleJson === 'string' && exported.bundleJson.includes('release-pulse'),
      importPreviewOk: preview.slug === 'release-pulse',
    };
  })()`);
  assert(seeded.exportHasZip && seeded.exportHasJson, "Widget export missing ZIP or JSON bundle");
  assert(seeded.importPreviewOk, "Widget JSON import preview failed");
  return seeded;
}

export async function seedOrbitWorkspace(
  { page, baseUrl, echoHome, fixture: { child: srv } }: E2eSession,
  seeded: SeededWorkspace,
  authHeader: string,
) {
  // 11. Orbit / Overview complete experience (galaxy canvas, drag-cluster, layouts, Space/Goal/Action views, Board face, rising sheet, Settings backdrop, portrait/phone/light)
  await page.setColorScheme("dark");
  await page.resize(1440, 900, false);

  // Seed 2 more spaces + goals + an action attached to Loftline's check so Orbit has rich multi-space, cluster, goal-ring, and check-spine data
  const orbitSeed = await page.eval<{
    space2Id: string;
    space3Id: string;
    goal2Id: string;
  }>(`(async () => {
    const rpc = async (method, payload) => {
      const res = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, payload }),
      });
      const body = await res.json();
      if (!body.ok) throw new Error(method + ' failed: ' + JSON.stringify(body.error));
      return body.result;
    };
    const mut = (id) => ({ mutationId: 'e2e_orb_' + id + '_' + Date.now() });
    const p2 = await rpc('echo.spaces.create', {
      ...mut('p2'),
      name: 'Kestrel',
      color: '#3d7bff',
    });
    const g2 = await rpc('echo.goals.create', {
      ...mut('g2'),
      spaceId: p2.id,
      title: 'Zero-downtime deploy pipeline',
      closeMode: 'all_checks',
      loopEnabled: false,
    });
    await rpc('echo.checks.create', {
      ...mut('c2a'),
      goalId: g2.id,
      text: 'Canary rollout verified in staging',
      decider: 'human',
    });
    await rpc('echo.checks.create', {
      ...mut('c2b'),
      goalId: g2.id,
      text: 'Rollback script passes smoke tests',
      decider: 'human',
    });
    const p3 = await rpc('echo.spaces.create', {
      ...mut('p3'),
      name: 'Vesper',
      color: '#f59e0b',
    });
    return { space2Id: p2.id, space3Id: p3.id, goal2Id: g2.id };
  })()`);

  // Create a second Action linked directly to Loftline + its goal check so the Action stage displays the corner ring + check spine
  const orbitActionRes = await fetch(`${baseUrl}/api/echo/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: authHeader,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "echo_create_action",
        arguments: {
          spaceId: seeded.spaceId,
          checkId: seeded.checkId,
          kind: "approval",
          ask: "Publish @loftline/viewport 2.4.0 to npm?",
          summary:
            "All frame-budget checks passed across 500 WebGL2 frames. Ready to tag and publish.",
          options: [
            {
              id: "publish",
              label: "Publish 2.4.0",
              hint: "Tag v2.4.0 and publish to npm",
              recommended: true,
            },
            { id: "hold", label: "Hold release", hint: "Keep changes on main without publishing" },
          ],
          recommendation: {
            optionId: "publish",
            rationale: "Benchmarks improved 42% with zero regressions.",
            suggestedRule: "Always run perf benchmarks before npm publish",
          },
          evidenceRefs: [
            {
              kind: "note",
              tone: "info",
              title: "Release readiness",
              body: "Package tarball verified: 48 kB gzipped, zero extraneous files.",
            },
          ],
        },
      },
    }),
  });
  const orbitActionJson = (await orbitActionRes.json()) as {
    result?: { content?: Array<{ text?: string }> };
  };
  const parsedOrbitAction = JSON.parse(orbitActionJson.result?.content?.[0]?.text ?? "{}") as {
    actionId?: string;
    action?: { id?: string };
    id?: string;
  };
  const orbitSpaceActionId =
    parsedOrbitAction.actionId ?? parsedOrbitAction.action?.id ?? parsedOrbitAction.id;
  assert(
    orbitSpaceActionId,
    `Failed to create space-linked Action for Orbit: ${JSON.stringify(orbitActionJson)}`,
  );

  // Ensure Kestrel's orchestrator workspace exists so we can read its scoped MCP token and seed an Action on Kestrel
  await page.eval(`(async () => {
    const res = await fetch('/api/echo/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'echo.orchestrator.ensureThread',
        payload: { mutationId: 'e2e_orb_kestrel_orch_' + Date.now(), spaceId: '${orbitSeed.space2Id}' },
      }),
    });
    const body = await res.json();
    if (!body.ok) throw new Error('ensureThread Kestrel failed: ' + JSON.stringify(body.error));
  })()`);
  const kestrelMcpFile = Path.join(echoHome, "orchestrators", orbitSeed.space2Id, ".mcp.json");
  assert(!Fs.existsSync(kestrelMcpFile), "MCP credentials must stay out of workspaces.");
  const kestrelAuthHeader = await fixtureBearer(srv, Path.dirname(kestrelMcpFile));
  assert(kestrelAuthHeader.startsWith("Bearer "), "Missing Kestrel MCP bearer token");

  const kestrelActionRes = await fetch(`${baseUrl}/api/echo/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: kestrelAuthHeader,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "echo_create_action",
        arguments: {
          kind: "input",
          ask: "Confirm canary traffic split percentage for staging?",
          summary: "Defaulting to 10% canary split before ramping to 100%.",
          options: [
            {
              id: "10pct",
              label: "Start at 10%",
              hint: "Route 10% of staging traffic first to limit blast radius",
              recommended: true,
            },
            {
              id: "25pct",
              label: "Start at 25%",
              hint: "Route 25% of staging traffic for faster canary signal",
            },
          ],
        },
      },
    }),
  });
  assert(kestrelActionRes.ok, "Failed to seed Kestrel open action for Orbit clustering test");
  return { orbitSeed, orbitSpaceActionId };
}
