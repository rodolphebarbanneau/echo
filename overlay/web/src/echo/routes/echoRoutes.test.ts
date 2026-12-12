import { describe, expect, it } from "vite-plus/test";
import {
  dashboardPathForOrbitTarget,
  echoRouteTargetKey,
  isEchoRedirectPathname,
  isRecordableWorkspacePathname,
  orbitPathForDashboardPath,
  recordBackgroundWorkspacePathname,
  resolveEchoRouteTarget,
  useBackgroundRouteStore,
  type EchoOrbitRouteTarget,
} from "./echoRoutes";

describe("echoRoutes", () => {
  it("parses all Echo main-app routes cleanly", () => {
    expect(resolveEchoRouteTarget("/echo")).toEqual({
      kind: "board",
      echoProjectId: null,
      pathname: "/echo",
    });
    expect(resolveEchoRouteTarget("/echo/")).toEqual({
      kind: "board",
      echoProjectId: null,
      pathname: "/echo",
    });
    expect(resolveEchoRouteTarget("/echo/board")).toEqual({
      kind: "board",
      echoProjectId: null,
      pathname: "/echo/board",
    });
    expect(resolveEchoRouteTarget("/echo/boards/focus-room")).toEqual({
      kind: "board",
      echoProjectId: null,
      boardSlug: "focus-room",
      pathname: "/echo/boards/focus-room",
    });
    expect(resolveEchoRouteTarget("/echo/projects/proj_1")).toEqual({
      kind: "board",
      echoProjectId: "proj_1",
      pathname: "/echo/projects/proj_1",
    });
    expect(resolveEchoRouteTarget("/echo/projects/proj_1/board")).toEqual({
      kind: "board",
      echoProjectId: "proj_1",
      pathname: "/echo/projects/proj_1/board",
    });
    expect(resolveEchoRouteTarget("/echo/projects/proj_1/boards/ops")).toEqual({
      kind: "board",
      echoProjectId: "proj_1",
      boardSlug: "ops",
      pathname: "/echo/projects/proj_1/boards/ops",
    });
    expect(resolveEchoRouteTarget("/echo/actions/act_42")).toEqual({
      kind: "action",
      actionId: "act_42",
      pathname: "/echo/actions/act_42",
    });
    expect(resolveEchoRouteTarget("/echo/projects/proj_1/goals/goal_7")).toEqual({
      kind: "goal",
      echoProjectId: "proj_1",
      goalId: "goal_7",
      pathname: "/echo/projects/proj_1/goals/goal_7",
    });
    expect(resolveEchoRouteTarget("/echo/orchestrator")).toEqual({
      kind: "orchestrator",
      echoProjectId: null,
      pathname: "/echo/orchestrator",
    });
    expect(resolveEchoRouteTarget("/echo/projects/proj_1/orchestrator")).toEqual({
      kind: "orchestrator",
      echoProjectId: "proj_1",
      pathname: "/echo/projects/proj_1/orchestrator",
    });
    expect(echoRouteTargetKey(resolveEchoRouteTarget("/echo/orchestrator"))).toBe(
      "orchestrator:home",
    );
    expect(echoRouteTargetKey(resolveEchoRouteTarget("/echo/projects/proj_1/orchestrator"))).toBe(
      "orchestrator:proj_1",
    );
  });

  it("ignores redirect, modal, auth, and non-Echo routes", () => {
    expect(resolveEchoRouteTarget("/echo/fleet")).toBeNull();
    expect(resolveEchoRouteTarget("/echo/widgets")).toBeNull();
    expect(resolveEchoRouteTarget("/echo/widgets/fip-radio")).toBeNull();
    expect(resolveEchoRouteTarget("/echo/projects/proj_1/rules")).toBeNull();
    expect(resolveEchoRouteTarget("/settings/general")).toBeNull();
    expect(resolveEchoRouteTarget("/settings/widgets")).toBeNull();
    expect(resolveEchoRouteTarget("/usage")).toBeNull();
    expect(resolveEchoRouteTarget("/env_1/thread_1")).toBeNull();
    expect(resolveEchoRouteTarget("/pull-requests")).toBeNull();

    expect(isEchoRedirectPathname("/echo/widgets/fip-radio")).toBe(true);
    expect(isEchoRedirectPathname("/echo/projects/proj_1/rules")).toBe(true);
    expect(isEchoRedirectPathname("/echo/fleet")).toBe(true);
    expect(isEchoRedirectPathname("/echo")).toBe(false);
  });

  it("preserves last non-modal workspace pathname across Settings and redirect visits", () => {
    useBackgroundRouteStore.getState().reset();
    expect(isRecordableWorkspacePathname("/")).toBe(false);
    expect(isRecordableWorkspacePathname("/settings/general")).toBe(false);
    expect(isRecordableWorkspacePathname("/echo/widgets/fip-radio")).toBe(false);
    expect(isRecordableWorkspacePathname("/pair")).toBe(false);
    expect(isRecordableWorkspacePathname("/echo/projects/proj_1")).toBe(true);
    expect(isRecordableWorkspacePathname("/env_1/thread_1")).toBe(true);

    recordBackgroundWorkspacePathname("/echo/projects/proj_1");
    expect(useBackgroundRouteStore.getState().lastWorkspacePathname).toBe("/echo/projects/proj_1");

    // Opening Settings or visiting legacy widget redirects must NOT clobber the background route
    recordBackgroundWorkspacePathname("/settings/general");
    recordBackgroundWorkspacePathname("/settings/widgets/fip-radio");
    recordBackgroundWorkspacePathname("/echo/widgets/fip-radio");
    recordBackgroundWorkspacePathname("/usage");
    expect(useBackgroundRouteStore.getState().lastWorkspacePathname).toBe("/echo/projects/proj_1");

    // Navigating to a thread replaces the background route cleanly
    recordBackgroundWorkspacePathname("/env_1/thread_9");
    expect(useBackgroundRouteStore.getState().lastWorkspacePathname).toBe("/env_1/thread_9");
    expect(echoRouteTargetKey(resolveEchoRouteTarget("/echo/projects/proj_1/goals/g1"))).toBe(
      "goal:proj_1:g1",
    );
  });

  it("parses all Orbit routes and maps Dashboard <-> Overview paths bidirectionally", () => {
    expect(resolveEchoRouteTarget("/echo/orbit")).toEqual({
      kind: "orbit",
      orbitLevel: "home",
      pathname: "/echo/orbit",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/")).toEqual({
      kind: "orbit",
      orbitLevel: "home",
      pathname: "/echo/orbit",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/loose")).toEqual({
      kind: "orbit",
      orbitLevel: "loose",
      pathname: "/echo/orbit/loose",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/projects/proj_1")).toEqual({
      kind: "orbit",
      orbitLevel: "project",
      echoProjectId: "proj_1",
      pathname: "/echo/orbit/projects/proj_1",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/projects/proj_1/goals/goal_7")).toEqual({
      kind: "orbit",
      orbitLevel: "goal",
      echoProjectId: "proj_1",
      goalId: "goal_7",
      pathname: "/echo/orbit/projects/proj_1/goals/goal_7",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/actions/act_42")).toEqual({
      kind: "orbit",
      orbitLevel: "action",
      actionId: "act_42",
      pathname: "/echo/orbit/actions/act_42",
    });

    expect(isRecordableWorkspacePathname("/echo/orbit")).toBe(true);
    expect(isRecordableWorkspacePathname("/echo/orbit/projects/proj_1")).toBe(true);
    expect(orbitPathForDashboardPath("/echo")).toBe("/echo/orbit");
    expect(orbitPathForDashboardPath("/echo/projects/proj_1")).toBe("/echo/orbit/projects/proj_1");
    expect(orbitPathForDashboardPath("/echo/projects/proj_1/goals/g1")).toBe(
      "/echo/orbit/projects/proj_1/goals/g1",
    );
    expect(orbitPathForDashboardPath("/echo/actions/act_1")).toBe("/echo/orbit/actions/act_1");
    expect(orbitPathForDashboardPath("/echo/orchestrator")).toBe("/echo/orbit");
    expect(orbitPathForDashboardPath("/echo/projects/proj_1/orchestrator")).toBe(
      "/echo/orbit/projects/proj_1",
    );

    const projTarget = resolveEchoRouteTarget("/echo/orbit/projects/proj_1") as EchoOrbitRouteTarget;
    expect(dashboardPathForOrbitTarget(projTarget)).toBe("/echo/projects/proj_1");
    expect(dashboardPathForOrbitTarget(projTarget, "ops")).toBe(
      "/echo/projects/proj_1/boards/ops",
    );
    const homeTarget = resolveEchoRouteTarget("/echo/orbit") as EchoOrbitRouteTarget;
    expect(dashboardPathForOrbitTarget(homeTarget)).toBe("/echo");
    expect(dashboardPathForOrbitTarget(homeTarget, "ops")).toBe("/echo/boards/ops");
  });
});
