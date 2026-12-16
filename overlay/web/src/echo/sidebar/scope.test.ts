import {
  captureDraft,
  draftKey,
  initialDraftOwner,
  intentKey,
  reconcileDrafts,
} from "./draftAssignment";
import { indexSpaces } from "./scope";
import {
  orchestratorThreadDestination,
  orchestratorThreadEntry,
  previousConversation,
} from "../routes/orchestratorThread";
import { survivingAnchor } from "./queueAnchor";
import {
  emptyEchoState,
  managedThreadKey,
  threadAssignmentKey,
  type EchoClientState,
} from "@echo/client/sync";
import type {
  Action,
  ActionId,
  Space,
  SpaceId,
  EnvironmentId,
  FleetEnvironment,
  IsoDateTime,
  ProjectId,
  SpaceProject,
  ThreadId,
  WakeId,
  WakeRecord,
  WidgetId,
  WidgetRecord,
  WidgetSlug,
} from "@echo/contracts";
import { summarizeSidebar } from "./summary";
import { projectVisibility } from "./projectVisibility";
import { threadMetadata } from "./threadMetadata";
import { describe, expect, it } from "vite-plus/test";
import {
  collectOrchestratorThreadIds,
  extractActionIdFromPath,
  extractSpaceIdFromPath,
  extractThreadRouteRef,
  filterThreadsForSpace,
  filterWorkT3Projects,
  isInternalProject,
  resolveEffectiveSpaceId,
  resolveThreadSpaceId,
  resolveOrchestratorThreadId,
  type SidebarT3Project,
  type SidebarThreadShell,
} from "./scope";

const ENV_MASTER = "env_master" as EnvironmentId;
const ENV_WORKER = "env_worker" as EnvironmentId;
const SPACE_A = "proj_alpha" as SpaceId;
const SPACE_B = "proj_beta" as SpaceId;
const SPACE_C = "proj_gamma" as SpaceId;
const REPO_A = "t3_repo_a" as ProjectId;
const REPO_LOOSE = "t3_repo_loose" as ProjectId;

it("keeps the workspace usable on malformed route escapes", () => {
  expect(extractSpaceIdFromPath("/echo/spaces/p%")).toBe("p%");
  expect(extractActionIdFromPath("/echo/orbit/actions/a%20b")).toBe("a b");
  expect(extractThreadRouteRef("/env%/thread%ZZ")).toEqual({
    environmentId: "env%",
    threadId: "thread%ZZ",
  });
});

it("never falls through to the Root thread for a missing or uninitialized Space", () => {
  const state = makeState({
    rootOrchestratorThreadId: "root" as ThreadId,
    spaces: new Map([
      [SPACE_A, makeSpace({ id: SPACE_A, orchestratorThreadId: "alpha" as ThreadId })],
      [SPACE_B, makeSpace({ id: SPACE_B })],
    ]),
  });
  expect(resolveOrchestratorThreadId(state, null)).toBe("root");
  expect(resolveOrchestratorThreadId(state, SPACE_A)).toBe("alpha");
  expect(resolveOrchestratorThreadId(state, SPACE_B)).toBeNull();
  expect(resolveOrchestratorThreadId(state, SPACE_C)).toBeNull();
});

function makeSpace(overrides: Partial<Space> & { readonly id: SpaceId }): Space {
  return {
    name: "Space",
    description: "",
    position: 0,
    icon: null,
    pinned: false,
    updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    color: "#3d7bff",
    status: "active",
    orchestratorThreadId: null,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    ...overrides,
  };
}

function makeThread(
  overrides: Partial<SidebarThreadShell> & { readonly id: string },
): SidebarThreadShell {
  return {
    environmentId: ENV_MASTER,
    projectId: REPO_LOOSE,
    title: "Work thread",
    branch: "feat/demo",
    runtimeMode: "auto-accept-edits",
    runtime: { status: "idle", lastError: null },
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeAction(overrides: Partial<Action> & { readonly id: ActionId }): Action {
  return {
    spaceId: null,
    checkId: null,
    environmentId: ENV_MASTER,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: "dedupe",
    kind: "approval",
    rank: 1,
    ask: "Approve deploy",
    summary: "Summary",
    options: [],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: "2026-01-05T10:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  };
}

function makeState(patch?: Partial<EchoClientState>): EchoClientState {
  return {
    ...emptyEchoState(),
    ...patch,
  };
}

function assignments(...items: [string, SpaceId | null][]): EchoClientState["threadAssignments"] {
  return new Map(
    items.map(([threadId, spaceId]) => [
      threadAssignmentKey(ENV_MASTER, threadId),
      {
        threadId: threadId as ThreadId,
        environmentId: ENV_MASTER,
        spaceId,
        source: "bind",
        revision: 1,
      },
    ]),
  );
}

describe("Action queue anchoring", () => {
  it("preserves the current card after insertions, then seeks a successor before a predecessor", () => {
    const anchor = { order: ["a", "b", "c", "d", "e"], index: 2, offset: -19 };
    expect(survivingAnchor(anchor, ["d", "a", "b", "c"])).toBe(3);
    expect(survivingAnchor(anchor, ["b", "e", "a"])).toBe(1);
    expect(survivingAnchor(anchor, ["b", "a"])).toBe(0);
    expect(survivingAnchor(anchor, ["x"])).toBeNull();
  });
});

describe("Space scope", () => {
  describe("collectOrchestratorThreadIds", () => {
    it("collects Root, Space, Wake orchestrator, and Widget builder thread IDs", () => {
      const rootOrch = "thr_root_orch" as ThreadId;
      const projOrch = "thr_proj_orch" as ThreadId;
      const wakeOrch = "thr_wake_orch" as ThreadId;
      const widgetBuilder = "thr_widget_builder" as ThreadId;

      const wake: WakeRecord = {
        id: "wake_1" as WakeId,
        spaceId: null,
        reason: "user_message",
        eventIds: [],
        status: "settled",
        orchestratorThreadId: wakeOrch,
        runId: null,
        toolCalls: 0,
        createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
        settledAt: null,
      };

      const widget: WidgetRecord = {
        id: "wid_builder" as WidgetId,
        slug: "fip-radio" as WidgetSlug,
        kind: "custom",
        origin: "local",
        status: "building",
        manifest: null,
        manifestDigest: "",
        codeDigest: "",
        gitCommitSha: null,
        builderThreadId: widgetBuilder,
        pendingBoardId: null,
        buildPrompt: "French FIP radio",
        updatedAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
      };

      const state = makeState({
        hydrated: true,
        rootOrchestratorThreadId: rootOrch,
        spaces: new Map([
          [SPACE_A, makeSpace({ id: SPACE_A, name: "Alpha", orchestratorThreadId: projOrch })],
        ]),
        wakes: new Map([[wake.id, wake]]),
        widgets: new Map([[widget.id, widget]]),
      });

      const ids = collectOrchestratorThreadIds(state);
      expect(ids.has(rootOrch)).toBe(true);
      expect(ids.has(projOrch)).toBe(true);
      expect(ids.has(wakeOrch)).toBe(true);
      expect(ids.has(widgetBuilder)).toBe(true);
      expect(ids.has("thr_work" as ThreadId)).toBe(false);
      const history = orchestratorThreadEntry(state, ENV_MASTER, {
        environmentId: ENV_MASTER,
        threadId: wakeOrch,
      });
      expect(history).toEqual({ environmentId: ENV_MASTER, threadId: wakeOrch, spaceId: null });
      const child = "old-chat" as ThreadId;
      expect(previousConversation(state, ENV_MASTER, history)).toEqual({
        threadId: wakeOrch,
        sideChatParentId: null,
      });
      expect(previousConversation(state, ENV_MASTER, { ...history!, sideChatId: child })).toEqual({
        threadId: child,
        sideChatParentId: wakeOrch,
      });
      expect(
        previousConversation(state, ENV_MASTER, {
          ...history!,
          threadId: rootOrch,
          sideChatId: child,
        }),
      ).toBeNull();
      expect(
        orchestratorThreadEntry(state, ENV_MASTER, {
          environmentId: ENV_MASTER,
          threadId: widgetBuilder,
        }),
      ).toBeNull();
    });
  });

  it("routes live conversations and their own side chats to the canonical Root or Space", () => {
    const root = "root-orchestrator" as ThreadId;
    const space = "space-orchestrator" as ThreadId;
    const child = "side-chat" as ThreadId;
    const state = makeState({
      hydrated: true,
      rootOrchestratorThreadId: root,
      spaces: new Map([[SPACE_A, makeSpace({ id: SPACE_A, orchestratorThreadId: space })]]),
    });
    for (const [threadId, spaceId, route] of [
      [root, null, { to: "/echo/orchestrator" }],
      [space, SPACE_A, { to: "/echo/spaces/$spaceId/orchestrator", params: { spaceId: SPACE_A } }],
    ] as const) {
      const ref = { environmentId: ENV_MASTER, threadId };
      const parent = orchestratorThreadEntry(state, ENV_MASTER, ref);
      expect(parent).toEqual({ ...ref, spaceId });
      const side = orchestratorThreadEntry(
        state,
        ENV_MASTER,
        { environmentId: ENV_MASTER, threadId: child },
        { sideChat: true, parentThreadId: threadId },
      );
      expect(orchestratorThreadDestination(side!)).toEqual({
        ...route,
        state: { echoOrchestrator: { ...ref, spaceId, sideChatId: child } },
      });
      expect(orchestratorThreadEntry(state, ENV_WORKER, ref)).toBeNull();
      expect(orchestratorThreadEntry({ ...state, hydrated: false }, ENV_MASTER, ref)).toBeNull();
      expect(
        orchestratorThreadEntry(
          state,
          ENV_MASTER,
          { ...ref, threadId: child },
          {
            sideChat: false,
            parentThreadId: threadId,
          },
        ),
      ).toBeNull();
    }
    expect(
      orchestratorThreadEntry(
        state,
        ENV_MASTER,
        {
          environmentId: ENV_MASTER,
          threadId: child,
        },
        { sideChat: true, parentThreadId: "native" as ThreadId },
      ),
    ).toBeNull();
  });

  describe("resolveEffectiveSpaceId", () => {
    it("uses explicit navigation origin before direct-link ownership, including Root", () => {
      const member: SpaceProject = {
        spaceId: SPACE_A,
        project: { environmentId: ENV_MASTER, projectId: REPO_A },
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
      const state = makeState({
        spaces: new Map([[SPACE_A, makeSpace({ id: SPACE_A, name: "Alpha" })]]),
        members: [member],
        threadAssignments: assignments(["thr_a", SPACE_A]),
        actions: new Map([
          ["act_1" as ActionId, makeAction({ id: "act_1" as ActionId, spaceId: SPACE_A })],
        ]),
      });
      for (const route of ["/echo/actions/act_1", `/${ENV_MASTER}/thr_a`]) {
        expect(resolveEffectiveSpaceId(route, null, state)).toBe(SPACE_A);
        expect(resolveEffectiveSpaceId(route, SPACE_A, state, null)).toBeNull();
        expect(resolveEffectiveSpaceId(route, null, state, SPACE_A)).toBe(SPACE_A);
      }
      // Resets to Root on /echo and /echo/orchestrator
      expect(resolveEffectiveSpaceId("/echo", SPACE_A, state)).toBeNull();
      expect(resolveEffectiveSpaceId("/echo/orchestrator", SPACE_A, state)).toBeNull();
      expect(resolveEffectiveSpaceId("/echo/boards/custom", SPACE_A, state)).toBeNull();
    });
  });

  describe("filterWorkT3Projects", () => {
    it("keeps a worker's matching native IDs visible before fleet discovery", () => {
      const id = "shared-id" as ThreadId;
      const state = makeState({
        hello: {
          masterEnvironmentId: ENV_MASTER,
          serverVersion: "1.0.0",
          apiVersion: 4,
          revision: 1,
          capabilities: [],
        },
        rootOrchestratorThreadId: id,
      });
      const threads = [ENV_MASTER, ENV_WORKER].map((environmentId) =>
        makeThread({ id, environmentId, projectId: REPO_A }),
      );
      const projects = threads.map(({ environmentId }) => ({
        environmentId,
        id: REPO_A,
        title: "Work",
        workspaceRoot: "/repos/work",
      }));
      expect(filterThreadsForSpace(state, threads, null, true)).toEqual([threads[1]]);
      expect(filterWorkT3Projects(state, projects, threads)).toEqual([projects[1]]);
      const separate = { ...state, otherWorkspaceHosts: new Set<string>([ENV_WORKER]) };
      expect(filterThreadsForSpace(separate, threads, null, true)).toEqual([]);
      expect(filterWorkT3Projects(separate, projects, threads)).toEqual([]);
    });

    it("excludes archived projects, Master orchestrator, and widget-builder workspaces while keeping work repos", () => {
      const makeEnv = (
        environmentId: EnvironmentId,
        role: "master" | "worker",
      ): FleetEnvironment => ({
        environmentId,
        name: (role === "master" ? "Master" : "Linux Worker") as FleetEnvironment["name"],
        role,
        endpointUrl: "http://127.0.0.1:3773",
        sessionSecretRef: "sec",
        scopes: [],
        status: "connected",
        t3Version: "1.0.0",
        capabilities: [],
        versionWarning: null,
        lastSeenAt: null,
      });

      const rootOrchThreadId = "thr_root_orch" as ThreadId;
      const widgetBuilderThreadId = "thr_widget_builder" as ThreadId;
      const widget: WidgetRecord = {
        id: "wid_1" as WidgetId,
        slug: "radio" as WidgetSlug,
        kind: "custom",
        origin: "local",
        status: "ok",
        manifest: null,
        manifestDigest: "",
        codeDigest: "",
        gitCommitSha: null,
        builderThreadId: widgetBuilderThreadId,
        updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
      const state = makeState({
        rootOrchestratorThreadId: rootOrchThreadId,
        environments: new Map([
          [ENV_MASTER, makeEnv(ENV_MASTER, "master")],
          [ENV_WORKER, makeEnv(ENV_WORKER, "worker")],
        ]),
        widgets: new Map([[widget.id, widget]]),
      });

      const t3Projects: ReadonlyArray<SidebarT3Project> = [
        {
          environmentId: ENV_MASTER,
          id: "t3_orch_by_thread",
          title: "root",
          workspaceRoot: "/var/echo/custom-orch-dir",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_widget_by_thread",
          title: "radio",
          workspaceRoot: "/var/echo/custom-widget-dir",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_orch_posix",
          title: "proj_alpha",
          workspaceRoot: "/home/dev/.echo/orchestrators/proj_alpha",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_orch_win",
          title: "root",
          workspaceRoot: "C:\\Users\\dev\\.echo\\orchestrators\\root",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_widget_posix",
          title: "fip-radio",
          workspaceRoot: "/home/dev/.echo/widget-builders/fip-radio",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_widget_win",
          title: "fip-radio",
          workspaceRoot: "C:\\Users\\dev\\.echo\\widget-builders\\fip-radio",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_archived",
          title: "old-repo",
          workspaceRoot: "/repos/old-repo",
          archivedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          environmentId: ENV_MASTER,
          id: REPO_A,
          title: "alpha-api",
          workspaceRoot: "/repos/alpha-api",
        },
        {
          environmentId: ENV_WORKER,
          id: "t3_worker_repo",
          title: "orchestrators-demo",
          workspaceRoot: "/srv/orchestrators/demo",
        },
      ];

      const t3Threads: ReadonlyArray<SidebarThreadShell> = [
        makeThread({
          environmentId: ENV_MASTER,
          id: rootOrchThreadId,
          projectId: "t3_orch_by_thread",
        }),
        makeThread({
          environmentId: ENV_MASTER,
          id: widgetBuilderThreadId,
          projectId: "t3_widget_by_thread",
        }),
      ];

      const filtered = filterWorkT3Projects(state, t3Projects, t3Threads);
      expect(filtered.map((p) => p.id)).toEqual([REPO_A, "t3_worker_repo"]);
    });

    it.each([
      ["Test", "C:\\Users\\me\\.echo\\demo\\t3\\projects\\Test"],
      ["Project", "/home/me/.echo/local/t3/projects/Project"],
      ["Echo Orchestrator", "/repos/app"],
      ["Echo Widget - FIP Radio", "/repos/radio"],
      ["orchestrators", "/home/me/.echo/demo/t3/projects/orchestrators"],
    ])("recognizes the user's %s repository under %s", (title, workspaceRoot) => {
      expect(isInternalProject({ title, workspaceRoot })).toBe(false);
    });

    it("identifies internal .echo directory, orchestrator, and widget-builder workspaces without matching user repos named echo", () => {
      expect(
        isInternalProject({
          title: "local",
          workspaceRoot: "C:\\Users\\tester\\.echo\\local",
        }),
      ).toBe(true);
      expect(
        isInternalProject({
          title: "Echo Orchestrator",
          workspaceRoot: "/tmp/appdata/orchestrators/root",
        }),
      ).toBe(true);
      expect(
        isInternalProject({
          title: "Echo Orchestrator - Test",
          workspaceRoot: "/tmp/appdata/orchestrators/space_test",
        }),
      ).toBe(true);
      expect(
        isInternalProject({
          title: "Echo Widget - FIP Radio",
          workspaceRoot: "/tmp/appdata/widget-builders/fip",
        }),
      ).toBe(true);
      expect(
        isInternalProject({
          title: "echo",
          workspaceRoot: "C:\\GitHub\\rodolphebarbanneau\\echo",
        }),
      ).toBe(false);
    });
  });
});

describe("native thread visibility", () => {
  const members: SpaceProject[] = [SPACE_A, SPACE_B, SPACE_C].map((spaceId) => ({
    spaceId,
    project: { environmentId: ENV_MASTER, projectId: REPO_A },
    addedAt: "2026-01-05T00:00:00.000Z" as IsoDateTime,
  }));
  const state = makeState({
    spaces: new Map([
      [SPACE_A, makeSpace({ id: SPACE_A })],
      [SPACE_B, makeSpace({ id: SPACE_B })],
      [SPACE_C, makeSpace({ id: SPACE_C, status: "archived" })],
    ]),
    members,
    threadAssignments: assignments(
      ["shared", SPACE_A],
      ["managed", SPACE_B],
      ["later", SPACE_B],
      ["done", SPACE_B],
    ),
    rootOrchestratorThreadId: "internal" as ThreadId,
    managedThreads: new Map([
      [
        managedThreadKey(ENV_MASTER, "managed"),
        {
          environmentId: ENV_MASTER,
          threadId: "managed" as ThreadId,
          managed: true,
          launchedByEcho: true,
          purpose: "work",
          autoFollowUps: 0,
          reviewRound: 0,
          spaceId: SPACE_B,
        },
      ],
    ]),
  });
  const shared = makeThread({ id: "shared", projectId: REPO_A });
  const managed = makeThread({ id: "managed", projectId: REPO_A });
  const worker = makeThread({ id: "shared", projectId: REPO_A, environmentId: ENV_WORKER });
  const loose = makeThread({ id: "loose" });
  const internal = makeThread({ id: "internal" });
  const threads = [shared, managed, worker, loose, internal];
  it("offers every public project on Root, including empty projects and linked checkouts", () => {
    const linked = {
      environmentId: ENV_MASTER,
      id: REPO_A,
      title: "Website",
      workspaceRoot: "/web",
    };
    const empty = { ...linked, id: REPO_LOOSE, title: "New repo", workspaceRoot: "/new" };
    const root = projectVisibility(state, threads, [linked, empty], null, false);
    const key = `${ENV_MASTER}:${REPO_A}`;
    const looseKey = `${ENV_MASTER}:${REPO_LOOSE}`;
    expect(root.includesGroup({ memberProjectRefs: [members[0]!.project] })).toBe(true);
    expect(
      root.includesGroup({
        memberProjectRefs: [{ environmentId: ENV_MASTER, projectId: REPO_LOOSE }],
      }),
    ).toBe(true);
    expect(root.threadsFor(null)).toEqual([worker, loose]);
    expect(root.draftKeys(null)).toEqual(new Set([key, looseKey]));
    // The native picker intersects the already scoped list.
    expect(root.threadsFor(new Set([key]))).toEqual([worker, loose]);
    expect(root.draftKeys(new Set([key]))).toEqual(new Set([key]));
    const scoped = projectVisibility(state, threads, [linked, empty], SPACE_A, false);
    expect(
      scoped.includesGroup({
        memberProjectRefs: [{ environmentId: ENV_MASTER, projectId: REPO_LOOSE }],
      }),
    ).toBe(false);
    expect(scoped.threadsFor(new Set([key]))).toEqual([shared]);
    expect(scoped.draftKeys(new Set([key, looseKey]))).toEqual(new Set([key]));
  });
  it("summarizes live thread activity per Space and skips settled and snoozed work", () => {
    const action = makeAction({
      id: "action" as ActionId,
      threadId: shared.id as ThreadId,
      spaceId: SPACE_A,
    });
    const { summaries, rootSummary } = summarizeSidebar(
      { ...state, actions: new Map([[action.id, action]]) },
      [
        shared,
        { ...managed, remoteWorking: true },
        { ...loose, remoteWorking: true },
        { ...loose, remoteWorking: true },
        { ...internal, remoteWorking: true },
        { ...managed, id: "later", remoteWorking: true, snoozedUntil: "2099-01-02T00:00:00Z" },
        { ...managed, id: "done", remoteWorking: true, settledOverride: "settled" },
      ],
      [],
      Date.parse("2026-01-02T00:00:00Z"),
    );
    const a = summaries.find((summary) => summary.space.id === SPACE_A);
    const b = summaries.find((summary) => summary.space.id === SPACE_B);
    expect(a).toMatchObject({ working: 0, pending: 1, activity: { ask: 1, idle: 0, working: 0 } });
    expect(b).toMatchObject({ working: 1, pending: 0, activity: { ask: 0, idle: 0, working: 1 } });
    expect(summaries.some(({ space }) => space.id === SPACE_C)).toBe(false);
    expect(rootSummary).toEqual({ space: null, working: 2, goals: 0 });
  });
  it("preserves user choice for a shared project and never picks the first membership", () => {
    expect(resolveThreadSpaceId(state, shared)).toBe(SPACE_A);
    expect(resolveThreadSpaceId({ ...state, members: [] }, shared)).toBe(SPACE_A);
    expect(resolveThreadSpaceId(state, worker)).toBeNull();
    expect(resolveThreadSpaceId(state, managed)).toBe(SPACE_B);
    const history = projectVisibility({ ...state, members: [] }, threads, [], SPACE_A, false);
    expect(history.includesGroup({ memberProjectRefs: [members[0]!.project] })).toBe(true);
    expect(history.isDestination(members[0]!.project)).toBe(false);
  });
  it("excludes Root orchestrators even from all threads and preserves source order", () => {
    expect(filterThreadsForSpace(state, threads, null, false)).toEqual([worker, loose]);
    expect(filterThreadsForSpace(state, threads, null, true)).toEqual([
      shared,
      managed,
      worker,
      loose,
    ]);
    expect(filterThreadsForSpace(state, threads, SPACE_A, true)).toEqual([shared]);
    expect(filterThreadsForSpace(state, threads, SPACE_B, false)).toEqual([managed]);
    expect(filterThreadsForSpace(state, threads, SPACE_C, false)).toEqual([]);
  });
  it("keeps the initiating assignment through scope changes and explicitly unassigned drafts", () => {
    const draft = {
      draftId: "one",
      threadId: "draft",
      environmentId: ENV_MASTER,
      projectId: REPO_A,
    };
    const index = indexSpaces(state);
    const start = captureDraft(undefined, draft, ENV_MASTER, SPACE_A, false, index);
    expect(start.spaceId).toBe(SPACE_A);
    expect(captureDraft(start, draft, ENV_MASTER, SPACE_B, false, new Map())).toBe(start);
    expect(captureDraft(undefined, draft, ENV_MASTER, null, false, index).spaceId).toBeNull();
    expect(initialDraftOwner(new Set([SPACE_A]), null, false)).toBe(SPACE_A);
    expect(initialDraftOwner(new Set([SPACE_A]), null, true)).toBeNull();
    const outside = { ...start, explicit: true, spaceId: null };
    const changed = { ...draft, projectId: REPO_LOOSE };
    expect(captureDraft(outside, changed, ENV_MASTER, SPACE_B, false, index).spaceId).toBeNull();
    expect(captureDraft(start, changed, ENV_MASTER, SPACE_B, false, index).spaceId).toBeNull();
    expect(
      projectVisibility(state, threads, [], SPACE_B, false, [start]).includesDraft(draft),
    ).toBe(false);
    expect(
      projectVisibility(state, threads, [], SPACE_A, false, [start]).includesDraft(draft),
    ).toBe(true);
    expect(resolveEffectiveSpaceId("/draft/one", SPACE_B, state, start.origin)).toBe(SPACE_A);
    expect(resolveEffectiveSpaceId("/draft/one", SPACE_B, state, null)).toBeNull();
  });
  it("commits only confirmed promotions, including a different final machine and thread", () => {
    const draft = { threadId: "draft", environmentId: ENV_MASTER, projectId: REPO_A };
    const initial = { drafts: {}, pending: {} };
    const blank = { draftThreadsByThreadKey: {}, promotedDraftRedirects: {} };
    const active = { ...blank, draftThreadsByThreadKey: { one: draft } };
    const started = reconcileDrafts(initial, active, state, ENV_MASTER, SPACE_A, false);
    const key = draftKey(ENV_MASTER, "one");
    expect(started.drafts[key]?.spaceId).toBe(SPACE_A);
    expect(reconcileDrafts(started, active, state, ENV_MASTER, SPACE_B, false)).toBe(started);
    expect(reconcileDrafts(started, active, state, ENV_WORKER, SPACE_B, false)).toBe(started);
    expect(reconcileDrafts(started, blank, state, ENV_MASTER, SPACE_B, false)).toEqual(initial);
    const target = { environmentId: ENV_WORKER, threadId: "live" };
    const promoted = { ...blank, promotedDraftRedirects: { one: target } };
    const result = reconcileDrafts(started, promoted, state, ENV_MASTER, SPACE_B, false);
    expect(result.drafts).toEqual({});
    expect(result.pending[intentKey(ENV_MASTER, ENV_WORKER, target.threadId)]).toMatchObject({
      ...target,
      spaceId: SPACE_A,
      origin: SPACE_A,
    });
    expect(reconcileDrafts(result, blank, state, ENV_MASTER, null, false)).toBe(result);
    const moved = {
      ...state,
      threadAssignments: new Map([
        [
          threadAssignmentKey(ENV_WORKER, target.threadId),
          {
            environmentId: ENV_WORKER,
            threadId: target.threadId as ThreadId,
            spaceId: SPACE_B,
            source: "move" as const,
            revision: 8,
          },
        ],
      ]),
    };
    expect(reconcileDrafts(result, blank, moved, ENV_MASTER, null, false)).toEqual(initial);
  });
  it("keeps archived owners available globally without putting them in Outside Spaces", () => {
    const archived = {
      ...state,
      hydrated: true,
      threadAssignments: assignments(["shared", SPACE_C]),
    };
    expect(filterThreadsForSpace(archived, [shared], null, false)).toEqual([]);
    expect(filterThreadsForSpace(archived, [shared], null, true)).toEqual([shared]);
    expect(resolveEffectiveSpaceId("/draft/test", SPACE_C, archived)).toBeNull();
  });
  it("keeps empty and fully settled Spaces in their user-defined order", () => {
    const ordered = {
      ...state,
      spaces: new Map([
        [SPACE_A, makeSpace({ id: SPACE_A, position: 0 })],
        [SPACE_B, makeSpace({ id: SPACE_B, position: 1 })],
        [SPACE_C, makeSpace({ id: SPACE_C, pinned: true, position: 2 })],
      ]),
      members: members.filter((m) => m.spaceId !== SPACE_C),
    };
    const inactive = summarizeSidebar(
      ordered,
      [{ ...managed, settledOverride: "settled" }],
      [],
    ).summaries;
    const running = summarizeSidebar(ordered, [{ ...managed, remoteWorking: true }], []).summaries;
    expect(inactive.map((item) => item.space.id)).toEqual([SPACE_C, SPACE_A, SPACE_B]);
    expect(running.map((item) => item.space.id)).toEqual([SPACE_C, SPACE_A, SPACE_B]);
    expect(running.map((item) => item.working)).toEqual([0, 0, 1]);
  });

  it("omits unconfigured metadata, respects explicit associations and counts only open actions in scope", () => {
    const lines = { top: [{ id: "title" }], middle: [], bottom: [] };
    expect(threadMetadata(state, threads, SPACE_A, lines)).toBeNull();
    const actions = [
      makeAction({ id: "a" as ActionId, threadId: shared.id as ThreadId, spaceId: SPACE_A }),
      makeAction({ id: "b" as ActionId, threadId: shared.id as ThreadId, spaceId: SPACE_B }),
      makeAction({
        id: "c" as ActionId,
        threadId: shared.id as ThreadId,
        spaceId: SPACE_A,
        status: "snoozed",
      }),
    ];
    const withActions = { ...state, actions: new Map(actions.map((a) => [a.id, a])) };
    const custom = {
      ...lines,
      bottom: [{ id: "pendingActions" }, { id: "spaceName" }, { id: "managed" }],
    };
    const lookup = threadMetadata(withActions, threads, SPACE_A, custom);
    expect(lookup?.(shared)).toMatchObject({ pending: 1, managed: false, space: { id: SPACE_A } });
    expect(lookup?.(worker)).toBeUndefined();
    const root = threadMetadata(withActions, threads, null, custom);
    expect(root?.(shared)).toMatchObject({ pending: 2, space: { id: SPACE_A } });
    expect(root?.(managed)).toMatchObject({ managed: true, space: { id: SPACE_B } });
    expect(root?.(loose)).toBeUndefined();
  });

  it("filters a large source snapshot without mutating native thread rows", () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      ...shared,
      id: String(i),
      environmentId: i % 2 ? ENV_WORKER : ENV_MASTER,
    }));
    const scoped = filterThreadsForSpace(
      {
        ...state,
        threadAssignments: assignments(...many.map((t): [string, SpaceId] => [t.id, SPACE_A])),
      },
      many,
      SPACE_A,
      false,
    );
    expect(scoped).toHaveLength(2500);
    expect(scoped[0]).toBe(many[0]);
    expect(scoped.at(-1)).toBe(many.at(-2));
  });

  it("keeps native scratch work separate from internal workspaces", () => {
    expect(isInternalProject({ id: "echo_internal_1", title: "work", workspaceRoot: "/any" })).toBe(
      true,
    );
    expect(
      isInternalProject({
        isScratch: true,
        title: "Scratch",
        workspaceRoot: "/home/.echo/scratch",
      }),
    ).toBe(false);
  });
});
