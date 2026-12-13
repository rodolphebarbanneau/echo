import {
  emptyEchoState,
  threadAssignmentKey,
  type EchoClientState,
} from "@echo/client-runtime/sync";
import type {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  Space,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  matchesBreadcrumbDraft,
  resolveThreadBreadcrumbSpace,
  threadBreadcrumbPeers,
  threadBreadcrumbScope,
} from "./threadBreadcrumbScope";

const now = "2026-01-01T00:00:00.000Z" as IsoDateTime;
const environmentId = "laptop" as EnvironmentId;
const remote = "worker" as EnvironmentId;
const thread = { environmentId, threadId: "work" as ThreadId };
const project = {
  environmentId,
  id: "infra" as ProjectId,
  title: "Infra",
  workspaceRoot: "/infra",
};

function space(name: string, status: Space["status"] = "active"): Space {
  return {
    id: name as SpaceId,
    name,
    status,
    color: "#123456",
    description: "",
    pinned: false,
    position: 0,
    icon: null,
    createdAt: now,
    updatedAt: now,
    orchestratorThreadId: null,
  };
}

const kestrel = space("Kestrel");
const atlas = space("Atlas");
const archived = space("Old", "archived");

function linked(...spaces: Space[]): EchoClientState {
  return {
    ...emptyEchoState(),
    hydrated: true,
    spaces: new Map([kestrel, atlas, archived].map((s) => [s.id, s])),
    members: spaces.map((s) => ({
      spaceId: s.id,
      project: { environmentId, projectId: project.id },
      addedAt: now,
    })),
  };
}

describe("Thread breadcrumb Space", () => {
  it("uses the captured draft owner for shared Projects without relying on membership order", () => {
    for (const state of [linked(atlas, kestrel), linked(kestrel, atlas)]) {
      expect(resolveThreadBreadcrumbSpace(state, thread, project, atlas.id)).toBe(atlas);
      expect(resolveThreadBreadcrumbSpace(state, thread, project, kestrel.id)).toBe(kestrel);
      expect(resolveThreadBreadcrumbSpace(state, thread, project, null)).toBeNull();
      expect(resolveThreadBreadcrumbSpace(state, thread, project, archived.id)).toBeNull();
    }
  });

  it("only shows an active draft assignment on a matching machine", () => {
    const state = linked(kestrel, archived);
    const draft = { environmentId, threadId: "draft" as ThreadId };
    expect(resolveThreadBreadcrumbSpace(state, draft, project, kestrel.id)).toBe(kestrel);
    expect(resolveThreadBreadcrumbSpace(state, draft, null, atlas.id)).toBeNull();
    expect(
      resolveThreadBreadcrumbSpace(state, draft, { ...project, isScratch: true }, atlas.id),
    ).toBeNull();
    expect(resolveThreadBreadcrumbSpace(linked(archived), draft, project, archived.id)).toBeNull();
  });

  it("does not borrow a Project identity during a machine switch", () => {
    const state = linked(kestrel);
    const remoteProject = { ...project, environmentId: remote };
    expect(resolveThreadBreadcrumbSpace(state, thread, remoteProject, kestrel.id)).toBeNull();
    const remoteThread = { ...thread, environmentId: remote };
    expect(resolveThreadBreadcrumbSpace(state, remoteThread, remoteProject)).toBeNull();
  });

  it("keeps an explicit assignment when the Project is unlinked or still loading", () => {
    const state: EchoClientState = {
      ...linked(atlas),
      threadAssignments: new Map([
        [
          threadAssignmentKey(environmentId, thread.threadId),
          {
            ...thread,
            spaceId: kestrel.id,
            source: "worker",
            revision: 1,
          },
        ],
      ]),
    };
    expect(resolveThreadBreadcrumbSpace(state, thread, project)).toBe(kestrel);
    expect(resolveThreadBreadcrumbSpace(state, thread, undefined)).toBe(kestrel);
    const remoteThread = { ...thread, environmentId: remote };
    expect(resolveThreadBreadcrumbSpace(state, remoteThread, null, kestrel.id)).toBeNull();
  });
});

describe("Thread breadcrumb switcher", () => {
  const session = { ...thread, projectId: project.id };
  const scope = { environmentId, projectId: project.id, spaceId: kestrel.id };
  const shell = (id: string, updatedAt = now as string) => ({
    id: id as ThreadId,
    projectId: project.id,
    environmentId,
    updatedAt,
    deletedAt: null as string | null,
  });
  const assigned = (id: string, spaceId: SpaceId) =>
    [
      threadAssignmentKey(environmentId, id),
      { environmentId, threadId: id as ThreadId, spaceId, source: "worker", revision: 1 },
    ] as const;
  const state: EchoClientState = {
    ...linked(atlas, kestrel),
    rootOrchestratorThreadId: "internal" as ThreadId,
    threadAssignments: new Map([
      assigned("work", kestrel.id),
      assigned("older", kestrel.id),
      assigned("other-project", kestrel.id),
      assigned("deleted", kestrel.id),
      assigned("sibling", atlas.id),
      assigned("archived", archived.id),
    ]),
  };
  const shells = [
    shell("older", "2025-01-01T00:00:00.000Z"),
    { ...shell("work"), environmentId: remote },
    shell("work"),
    { ...shell("other-project"), projectId: "elsewhere" as ProjectId },
    { ...shell("deleted"), deletedAt: now },
    shell("sibling"),
    shell("archived"),
    shell("internal"),
    shell("unassigned"),
  ];

  it("uses the current assignment and exact machine and Project, newest first", () => {
    expect(threadBreadcrumbScope(state, thread, project)).toEqual(scope);
    expect(threadBreadcrumbPeers(state, scope, shells).map((t) => t.id)).toEqual(["work", "older"]);
    expect(shells[0]?.id).toBe("older");
  });

  it("keeps unassigned and no-project threads separate from other Spaces and machines", () => {
    const root = { ...scope, spaceId: null };
    const noProject = { ...project, isScratch: true };
    const current = { ...thread, threadId: "unassigned" as ThreadId };
    expect(threadBreadcrumbScope(state, current, noProject)).toEqual(root);
    expect(threadBreadcrumbPeers(state, root, shells).map((t) => t.id)).toEqual(["unassigned"]);
  });

  it("does not turn a missing, archived, internal or foreign context into a global picker", () => {
    expect(threadBreadcrumbScope(emptyEchoState(), thread, project)).toBeNull();
    expect(threadBreadcrumbScope(state, thread, null)).toBeNull();
    expect(threadBreadcrumbScope(state, thread, { ...project, environmentId: remote })).toBeNull();
    expect(threadBreadcrumbScope(state, thread, { ...project, archivedAt: now })).toBeNull();
    expect(
      threadBreadcrumbScope(state, thread, { ...project, id: "echo_internal_agent" as ProjectId }),
    ).toBeNull();
    for (const id of ["archived", "internal"]) {
      expect(
        threadBreadcrumbScope(state, { ...thread, threadId: id as ThreadId }, project),
      ).toBeNull();
    }
  });

  it("only lists drafts whose captured owner and native session still match", () => {
    const intent = { ...session, spaceId: kestrel.id };
    expect(threadBreadcrumbScope(state, thread, project, atlas.id)?.spaceId).toBe(atlas.id);
    expect(threadBreadcrumbScope(state, thread, project, null)?.spaceId).toBeNull();
    expect(matchesBreadcrumbDraft(scope, session, intent)).toBe(true);
    expect(matchesBreadcrumbDraft(scope, session, undefined)).toBe(false);
    expect(matchesBreadcrumbDraft(scope, session, { ...intent, spaceId: atlas.id })).toBe(false);
    expect(matchesBreadcrumbDraft(scope, session, { ...intent, threadId: "replaced" })).toBe(false);
    expect(matchesBreadcrumbDraft(scope, { ...session, environmentId: remote }, intent)).toBe(
      false,
    );
    expect(matchesBreadcrumbDraft(scope, session, { ...intent, projectId: "elsewhere" })).toBe(
      false,
    );
  });
});
