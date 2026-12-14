import type { EnvironmentId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { resolveWorkspaceTarget, type HostCandidate, type HostProbe } from "./workspaceStore";

const LOCAL_ID = "env_local" as EnvironmentId;
const VPS_ID = "env_vps" as EnvironmentId;
const WORKER_ID = "env_worker" as EnvironmentId;

function makeCandidate(
  environmentId: EnvironmentId,
  overrides: Partial<HostCandidate> = {},
): HostCandidate {
  return {
    environmentId,
    label: environmentId === LOCAL_ID ? "This machine" : "VPS Master",
    isPrimary: environmentId === LOCAL_ID,
    isConnected: true,
    hasPreparedConnection: true,
    ...overrides,
  };
}

describe("resolveWorkspaceTarget", () => {
  it("selects local primary in auto mode when local runs as Master", () => {
    const resolved = resolveWorkspaceTarget({
      preferredHostEnvironmentId: null,
      candidates: [makeCandidate(LOCAL_ID), makeCandidate(VPS_ID)],
      probes: new Map<EnvironmentId, HostProbe>([
        [LOCAL_ID, { status: "master" }],
        [VPS_ID, { status: "master" }],
      ]),
      localEnvironmentDisabled: false,
      localRole: "master",
    });

    expect(resolved).toEqual({
      kind: "environment",
      environmentId: LOCAL_ID,
      label: "This machine",
      isPrimary: true,
      isExplicit: false,
    });
  });

  it.each(["off", "worker"] as const)(
    "never picks an arbitrary connected workspace in %s mode",
    (localRole) => {
      expect(
        resolveWorkspaceTarget({
          preferredHostEnvironmentId: null,
          candidates: [makeCandidate(LOCAL_ID), makeCandidate(WORKER_ID), makeCandidate(VPS_ID)],
          probes: new Map([[VPS_ID, { status: "master" }]]),
          localEnvironmentDisabled: localRole === "off",
          localRole,
        }).kind,
      ).toBe("none");
    },
  );

  it("strictly honors an explicit remote VPS Master pin even if temporarily offline", () => {
    const resolved = resolveWorkspaceTarget({
      preferredHostEnvironmentId: VPS_ID,
      candidates: [
        makeCandidate(LOCAL_ID),
        makeCandidate(VPS_ID, {
          label: "My VPS",
          isConnected: false,
          hasPreparedConnection: false,
        }),
      ],
      probes: new Map<EnvironmentId, HostProbe>([
        [LOCAL_ID, { status: "master" }],
        [VPS_ID, { status: "offline" }],
      ]),
      localEnvironmentDisabled: false,
      localRole: "master",
    });

    expect(resolved).toEqual({
      kind: "environment",
      environmentId: VPS_ID,
      label: "My VPS",
      isPrimary: false,
      isExplicit: true,
    });
  });

  it("returns actionable kind='none' when local is off or worker and no remote server exists", () => {
    const offResolved = resolveWorkspaceTarget({
      preferredHostEnvironmentId: null,
      candidates: [],
      probes: new Map(),
      localEnvironmentDisabled: true,
      localRole: "off",
    });
    expect(offResolved.kind).toBe("none");

    const workerResolved = resolveWorkspaceTarget({
      preferredHostEnvironmentId: null,
      candidates: [makeCandidate(LOCAL_ID)],
      probes: new Map<EnvironmentId, HostProbe>([[LOCAL_ID, { status: "worker_only" }]]),
      localEnvironmentDisabled: false,
      localRole: "worker",
    });
    expect(workerResolved.kind).toBe("none");
  });
});
