import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";

interface Snapshot {
  actions: Record<string, unknown>[];
  spaces: Record<string, unknown>[];
  goals: Record<string, unknown>[];
}

/** Scale only the synthetic snapshot, forwarding every other RPC unchanged. */
export async function interceptSnapshot(page: Page, update: (snapshot: Snapshot) => void) {
  const rpc = "**/api/echo/rpc";
  await page.route(rpc, async (route) => {
    const req = route.request().postDataJSON();
    if (req?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    update(body.result);
    await route.fulfill({ response, json: body });
  });
  return () => page.unroute(rpc);
}

export function scaleQueue(snapshot: Snapshot, targetSize: number) {
  if (targetSize > 0) {
    const openTemplate = snapshot.actions.find((a) => a.status === "open");
    if (openTemplate) {
      snapshot.actions = Array.from({ length: targetSize }, (_, i) => ({
        ...openTemplate,
        id: `act_perf_${String(i).padStart(4, "0")}`,
        ask: `Performance review decision ${i + 1} for cluster ${i % 12}`,
      }));
    }
  }
}

export function addPickerOptions(snapshot: Snapshot, pickerSpaceId: string) {
  for (let i = 1; i <= 80; i += 1) {
    snapshot.spaces.push({
      ...snapshot.spaces[0],
      id: "space_perf_" + i,
      name: "Space Bench " + i,
      position: 100 + i,
    });
    snapshot.goals.push({
      ...snapshot.goals[0],
      id: "goal_perf_" + i,
      title: "Milestone Bench " + i,
      spaceId: pickerSpaceId,
      status: i === 80 ? "achieved" : "paused",
      achievedAt: i === 80 ? snapshot.goals[0]!.createdAt : null,
    });
  }
}

export function scaleOrbit(snapshot: Snapshot, scaleSpaces: number) {
  const palette = ["#2dd4bf", "#3d7bff", "#a855f7", "#f97316", "#f59e0b", "#10b981", "#ec4899"];
  const { spaces: baseSpaces, goals: baseGoals, actions: baseActions } = snapshot;
  const openAction = baseActions.find((a) => a.status === "open") ?? baseActions[0];
  const templateSpace = baseSpaces[0];
  const templateGoal = baseGoals[0];
  const extraNeeded = Math.max(0, scaleSpaces - baseSpaces.length);

  for (let i = 0; i < extraNeeded; i += 1) {
    const sid = `space_orbit_scale_${String(i).padStart(2, "0")}`;
    snapshot.spaces.push({
      ...templateSpace,
      id: sid,
      name: `Cluster ${i + 1}`,
      color: palette[i % palette.length],
      position: 50 + i,
      pinned: i < 2,
    });
    if (templateGoal) {
      const gid = `goal_orbit_scale_${String(i).padStart(2, "0")}`;
      snapshot.goals.push({
        ...templateGoal,
        id: gid,
        spaceId: sid,
        title: `Deliver milestone ${i + 1}`,
      });
    }
    if (openAction) {
      for (let a = 0; a < 3; a += 1) {
        snapshot.actions.push({
          ...openAction,
          id: `act_orbit_scale_${i}_${a}`,
          spaceId: sid,
          kind: a === 0 ? "approval" : a === 1 ? "review" : "input",
          ask: `Review change ${a + 1} in Cluster ${i + 1}`,
        });
      }
    }
  }
}
