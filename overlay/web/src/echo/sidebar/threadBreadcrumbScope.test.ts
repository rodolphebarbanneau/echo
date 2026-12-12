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
import { resolveThreadBreadcrumbSpace } from "./threadBreadcrumbScope";

const now = "2026-01-01T00:00:00.000Z" as IsoDateTime;
const environmentId = "laptop" as EnvironmentId;
const remote = "worker" as EnvironmentId;
const thread = { environmentId, threadId: "work" as ThreadId };
const project = { environmentId, id: "infra" as ProjectId };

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
