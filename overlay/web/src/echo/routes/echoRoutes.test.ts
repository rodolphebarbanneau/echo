import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, SpaceId } from "@echo/contracts";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { emptyProfile, withEntry } from "../stores/workspaceRegistry";
import {
  boardDestination,
  dashboardPathForOrbitTarget,
  echoRouteTargetKey,
  isEchoRedirectPathname,
  isRecordableWorkspacePathname,
  orbitOverviewDestination,
  orbitDestination,
  orbitPathForDashboardPath,
  recordBackgroundWorkspacePathname,
  resolveChatLanding,
  resolveEchoRouteTarget,
  useBackgroundRouteStore,
  type EchoOrbitRouteTarget,
} from "./echoRoutes";

describe("echoRoutes", () => {
  it("opens Root and Space boards without pinning a slug or restoring a conversation", () => {
    const spaceId = "proj_1" as SpaceId;
    expect(boardDestination(null, null)).toEqual({ to: "/echo" });
    expect(boardDestination(spaceId, null)).toEqual({
      to: "/echo/spaces/$spaceId",
      params: { spaceId },
    });
  });

  it("clears the board, group and conversation on Root and Space Orbit breadcrumbs", () => {
    const spaceId = "proj_1" as SpaceId;
    expect(orbitOverviewDestination(null)).toEqual({ to: "/echo/orbit", search: {} });
    expect(orbitOverviewDestination(spaceId)).toEqual({
      to: "/echo/orbit/spaces/$spaceId",
      params: { spaceId },
      search: {},
    });
  });

  it("uses an internal router destination when preloading a restored workspace", () => {
    const before = useWorkspaceStore.getState();
    const id = "test-host" as EnvironmentId;
    const path = "/echo/spaces/one/orchestrator";
    try {
      useWorkspaceStore.setState({
        preferredHostEnvironmentId: id,
        profile: { ...withEntry(emptyProfile, id, { path }), selected: id },
      });
      let destination: unknown;
      try {
        resolveChatLanding({ location: { searchStr: "" } });
      } catch (redirect) {
        destination = redirect;
      }
      expect(destination).toMatchObject({ options: { to: path, replace: true } });
    } finally {
      useWorkspaceStore.setState(before);
    }
  });

  it("opens the native draft landing only for an explicit draft request", () => {
    const land = (searchStr: string) => resolveChatLanding({ location: { searchStr } });
    expect(land("?draft=1")).toBeUndefined();
    for (const search of ["", "?draft=10", "?otherdraft=1"]) {
      expect(() => land(search)).toThrow();
    }
  });

  it("parses all Echo main-app routes cleanly", () => {
    expect(resolveEchoRouteTarget("/echo")).toEqual({
      kind: "board",
      spaceId: null,
      pathname: "/echo",
    });
    expect(resolveEchoRouteTarget("/echo/")).toEqual({
      kind: "board",
      spaceId: null,
      pathname: "/echo",
    });
    expect(resolveEchoRouteTarget("/echo/board")).toEqual({
      kind: "board",
      spaceId: null,
      pathname: "/echo/board",
    });
    expect(resolveEchoRouteTarget("/echo/boards/focus-room")).toEqual({
      kind: "board",
      spaceId: null,
      boardSlug: "focus-room",
      pathname: "/echo/boards/focus-room",
    });
    expect(resolveEchoRouteTarget("/echo/spaces/proj_1")).toEqual({
      kind: "board",
      spaceId: "proj_1",
      pathname: "/echo/spaces/proj_1",
    });
    expect(resolveEchoRouteTarget("/echo/spaces/proj_1/board")).toEqual({
      kind: "board",
      spaceId: "proj_1",
      pathname: "/echo/spaces/proj_1/board",
    });
    expect(resolveEchoRouteTarget("/echo/spaces/proj_1/boards/ops")).toEqual({
      kind: "board",
      spaceId: "proj_1",
      boardSlug: "ops",
      pathname: "/echo/spaces/proj_1/boards/ops",
    });
    expect(resolveEchoRouteTarget("/echo/actions/act_42")).toEqual({
      kind: "action",
      actionId: "act_42",
      pathname: "/echo/actions/act_42",
    });
    expect(resolveEchoRouteTarget("/echo/spaces/proj_1/goals/goal_7")).toEqual({
      kind: "goal",
      spaceId: "proj_1",
      goalId: "goal_7",
      pathname: "/echo/spaces/proj_1/goals/goal_7",
    });
    expect(resolveEchoRouteTarget("/echo/orchestrator")).toEqual({
      kind: "orchestrator",
      spaceId: null,
      pathname: "/echo/orchestrator",
    });
    expect(resolveEchoRouteTarget("/echo/spaces/proj_1/orchestrator")).toEqual({
      kind: "orchestrator",
      spaceId: "proj_1",
      pathname: "/echo/spaces/proj_1/orchestrator",
    });
    expect(echoRouteTargetKey(resolveEchoRouteTarget("/echo/orchestrator"))).toBe(
      "orchestrator:root",
    );
    expect(echoRouteTargetKey(resolveEchoRouteTarget("/echo/spaces/proj_1/orchestrator"))).toBe(
      "orchestrator:proj_1",
    );
  });

  it("ignores redirect, modal, auth, and non-Echo routes", () => {
    expect(resolveEchoRouteTarget("/echo/fleet")).toBeNull();
    expect(resolveEchoRouteTarget("/echo/widgets")).toBeNull();
    expect(resolveEchoRouteTarget("/echo/widgets/fip-radio")).toBeNull();
    expect(resolveEchoRouteTarget("/echo/spaces/proj_1/rules")).toBeNull();
    expect(resolveEchoRouteTarget("/settings/general")).toBeNull();
    expect(resolveEchoRouteTarget("/settings/widgets")).toBeNull();
    expect(resolveEchoRouteTarget("/usage")).toBeNull();
    expect(resolveEchoRouteTarget("/env_1/thread_1")).toBeNull();
    expect(resolveEchoRouteTarget("/pull-requests")).toBeNull();

    expect(isEchoRedirectPathname("/echo/widgets/fip-radio")).toBe(true);
    expect(isEchoRedirectPathname("/echo/spaces/proj_1/rules")).toBe(true);
    expect(isEchoRedirectPathname("/echo/fleet")).toBe(true);
    expect(isEchoRedirectPathname("/echo")).toBe(false);
  });

  it("preserves last non-modal workspace pathname across Settings and redirect visits", () => {
    useBackgroundRouteStore.getState().reset();
    expect(isRecordableWorkspacePathname("/")).toBe(false);
    expect(isRecordableWorkspacePathname("/settings/general")).toBe(false);
    expect(isRecordableWorkspacePathname("/echo/widgets/fip-radio")).toBe(false);
    expect(isRecordableWorkspacePathname("/pair")).toBe(false);
    expect(isRecordableWorkspacePathname("/echo/spaces/proj_1")).toBe(true);
    expect(isRecordableWorkspacePathname("/env_1/thread_1")).toBe(true);

    recordBackgroundWorkspacePathname("/echo/spaces/proj_1");
    expect(useBackgroundRouteStore.getState().lastWorkspacePathname).toBe("/echo/spaces/proj_1");

    // Opening Settings or visiting legacy widget redirects must NOT clobber the background route
    recordBackgroundWorkspacePathname("/settings/general");
    recordBackgroundWorkspacePathname("/settings/widgets/fip-radio");
    recordBackgroundWorkspacePathname("/echo/widgets/fip-radio");
    recordBackgroundWorkspacePathname("/usage");
    expect(useBackgroundRouteStore.getState().lastWorkspacePathname).toBe("/echo/spaces/proj_1");

    // Navigating to a thread replaces the background route cleanly
    recordBackgroundWorkspacePathname("/env_1/thread_9");
    expect(useBackgroundRouteStore.getState().lastWorkspacePathname).toBe("/env_1/thread_9");
    expect(echoRouteTargetKey(resolveEchoRouteTarget("/echo/spaces/proj_1/goals/g1"))).toBe(
      "goal:proj_1:g1",
    );
  });

  it("parses all Orbit routes and maps Dashboard <-> Overview paths bidirectionally", () => {
    expect(resolveEchoRouteTarget("/echo/orbit")).toEqual({
      kind: "orbit",
      orbitLevel: "root",
      pathname: "/echo/orbit",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/")).toEqual({
      kind: "orbit",
      orbitLevel: "root",
      pathname: "/echo/orbit",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/loose")).toEqual({
      kind: "orbit",
      orbitLevel: "loose",
      pathname: "/echo/orbit/loose",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/spaces/proj_1")).toEqual({
      kind: "orbit",
      orbitLevel: "space",
      spaceId: "proj_1",
      pathname: "/echo/orbit/spaces/proj_1",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/spaces/proj_1/goals/goal_7")).toEqual({
      kind: "orbit",
      orbitLevel: "goal",
      spaceId: "proj_1",
      goalId: "goal_7",
      pathname: "/echo/orbit/spaces/proj_1/goals/goal_7",
    });
    expect(resolveEchoRouteTarget("/echo/orbit/actions/act_42")).toEqual({
      kind: "orbit",
      orbitLevel: "action",
      actionId: "act_42",
      pathname: "/echo/orbit/actions/act_42",
    });

    expect(isRecordableWorkspacePathname("/echo/orbit")).toBe(true);
    expect(isRecordableWorkspacePathname("/echo/orbit/spaces/proj_1")).toBe(true);
    expect(orbitPathForDashboardPath("/echo/boards/release")).toBe("/echo/orbit?board=release");
    expect(orbitPathForDashboardPath("/echo/spaces/s1/boards/board")).toBe(
      "/echo/orbit/spaces/s1?board=board",
    );
    expect(orbitPathForDashboardPath("/echo")).toBe("/echo/orbit");
    expect(orbitPathForDashboardPath("/echo/spaces/proj_1")).toBe("/echo/orbit/spaces/proj_1");
    expect(orbitPathForDashboardPath("/echo/spaces/proj_1/goals/g1")).toBe(
      "/echo/orbit/spaces/proj_1/goals/g1",
    );
    expect(orbitPathForDashboardPath("/echo/actions/act_1")).toBe("/echo/orbit/actions/act_1");
    expect(orbitPathForDashboardPath("/echo/orchestrator")).toBe("/echo/orbit");
    expect(orbitDestination("/echo/orchestrator")).toEqual({
      href: "/echo/orbit",
      state: { echoOrbitConversation: true },
    });
    expect(orbitDestination("/echo/spaces/proj_1/orchestrator")).toEqual({
      href: "/echo/orbit/spaces/proj_1",
      state: { echoOrbitConversation: true },
    });
    expect(orbitDestination("/echo/spaces/proj_1")).toEqual({ href: "/echo/orbit/spaces/proj_1" });
    expect(orbitPathForDashboardPath("/echo/spaces/proj_1/orchestrator")).toBe(
      "/echo/orbit/spaces/proj_1",
    );

    const projTarget = resolveEchoRouteTarget("/echo/orbit/spaces/proj_1") as EchoOrbitRouteTarget;
    expect(dashboardPathForOrbitTarget(projTarget)).toBe("/echo/spaces/proj_1");
    expect(dashboardPathForOrbitTarget(projTarget, "ops")).toBe("/echo/spaces/proj_1/boards/ops");
    expect(dashboardPathForOrbitTarget(projTarget, "board")).toBe(
      "/echo/spaces/proj_1/boards/board",
    );
    const rootTarget = resolveEchoRouteTarget("/echo/orbit") as EchoOrbitRouteTarget;
    expect(dashboardPathForOrbitTarget(rootTarget)).toBe("/echo");
    expect(dashboardPathForOrbitTarget(rootTarget, "ops")).toBe("/echo/boards/ops");
  });
});
