import { emptyEchoState, type EchoClientState } from "@echo/client-runtime/sync";
import type { EchoProjectId, EnvironmentId, ProjectId } from "@echo/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";
import { resolveEchoNewThreadPlan } from "./useEchoNewThread.logic";

const ENV_LOCAL = "env_local" as EnvironmentId;
const ENV_VPS = "env_vps" as EnvironmentId;
const ECHO_PROJ_A = "ep_alpha" as EchoProjectId;
const T3_PROJ_REPO = "proj_repo_1" as ProjectId;
const T3_PROJ_SCRATCH = "proj_scratch" as ProjectId;
const T3_PROJ_ORCH = "proj_orch" as ProjectId;

function stateWithMember(): EchoClientState {
  const base = emptyEchoState();
  return {
    ...base,
    members: [
      {
        echoProjectId: ECHO_PROJ_A,
        environmentId: ENV_VPS,
        t3ProjectId: T3_PROJ_REPO,
        addedAt: "2026-01-01T00:00:00.000Z" as never,
      },
    ],
  };
}

describe("resolveEchoNewThreadPlan", () => {
  it("immediately starts a Scratch thread when zero repositories exist (never blocks)", () => {
    const plan = resolveEchoNewThreadPlan({
      state: emptyEchoState(),
      t3Projects: [
        {
          environmentId: ENV_LOCAL,
          id: T3_PROJ_ORCH,
          title: "Echo Home Orchestrator",
          workspaceRoot: "/home/user/.echo/orchestrators/home",
        },
        {
          environmentId: ENV_LOCAL,
          id: T3_PROJ_SCRATCH,
          title: "Scratch",
          workspaceRoot: "/home/user/.echo/userdata/scratch",
        },
      ],
      t3Threads: [],
      activeProjectId: null,
      defaultProjectRef: null,
      preferredEnvironmentId: ENV_LOCAL,
      scratchWorkspaceRootFor: (envId) =>
        envId === ENV_LOCAL ? "/home/user/.echo/userdata/scratch" : null,
      resolveScratchEnvironmentId: () => ENV_LOCAL,
      availableEnvironmentIds: [ENV_LOCAL],
    });

    expect(plan).toEqual({ kind: "scratch", environmentId: ENV_LOCAL });
  });

  it("falls back to Scratch on multi-VPS setups and prefers the active Master environment", () => {
    const plan = resolveEchoNewThreadPlan({
      state: emptyEchoState(),
      t3Projects: [],
      t3Threads: [],
      activeProjectId: null,
      defaultProjectRef: null,
      preferredEnvironmentId: ENV_VPS,
      scratchWorkspaceRootFor: (envId) => (envId ? `/srv/${envId}/scratch` : null),
      resolveScratchEnvironmentId: () => null,
      availableEnvironmentIds: [ENV_LOCAL, ENV_VPS],
    });

    expect(plan).toEqual({ kind: "scratch", environmentId: ENV_VPS });
  });

  it("starts a clean Scratch thread inside an Echo project with zero linked repos instead of hijacking another repo", () => {
    const plan = resolveEchoNewThreadPlan({
      state: emptyEchoState(),
      t3Projects: [
        {
          environmentId: ENV_LOCAL,
          id: "proj_unrelated" as ProjectId,
          title: "Unrelated Repo",
          workspaceRoot: "/work/unrelated",
        },
      ],
      t3Threads: [],
      activeProjectId: ECHO_PROJ_A,
      defaultProjectRef: scopeProjectRef(ENV_LOCAL, "proj_unrelated" as ProjectId),
      preferredEnvironmentId: ENV_VPS,
      scratchWorkspaceRootFor: (envId) => (envId === ENV_VPS ? "/srv/vps/scratch" : null),
      resolveScratchEnvironmentId: () => ENV_VPS,
      availableEnvironmentIds: [ENV_LOCAL, ENV_VPS],
    });

    expect(plan).toEqual({ kind: "scratch", environmentId: ENV_VPS });
  });

  it("targets the active Echo project's primary linked repository when available", () => {
    const plan = resolveEchoNewThreadPlan({
      state: stateWithMember(),
      t3Projects: [
        {
          environmentId: ENV_LOCAL,
          id: "proj_other" as ProjectId,
          title: "Other",
          workspaceRoot: "/work/other",
        },
        {
          environmentId: ENV_VPS,
          id: T3_PROJ_REPO,
          title: "Alpha Repo",
          workspaceRoot: "/srv/alpha",
        },
      ],
      t3Threads: [],
      activeProjectId: ECHO_PROJ_A,
      defaultProjectRef: scopeProjectRef(ENV_LOCAL, "proj_other" as ProjectId),
      preferredEnvironmentId: ENV_VPS,
      scratchWorkspaceRootFor: () => null,
      resolveScratchEnvironmentId: () => null,
      availableEnvironmentIds: [ENV_LOCAL, ENV_VPS],
    });

    expect(plan).toEqual({
      kind: "project",
      projectRef: scopeProjectRef(ENV_VPS, T3_PROJ_REPO),
    });
  });

  it("returns no-environment only when zero repositories and zero connected servers exist", () => {
    const plan = resolveEchoNewThreadPlan({
      state: emptyEchoState(),
      t3Projects: [],
      t3Threads: [],
      activeProjectId: null,
      defaultProjectRef: null,
      preferredEnvironmentId: null,
      scratchWorkspaceRootFor: () => null,
      resolveScratchEnvironmentId: () => null,
      availableEnvironmentIds: [],
    });

    expect(plan).toEqual({ kind: "no-environment" });
  });
});
