import type { EnvironmentId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveEffectiveEchoMasterTarget,
  type EchoMasterCandidate,
  type EchoMasterProbeInfo,
} from "./echoMasterStore";

const LOCAL_ID = "env_local" as EnvironmentId;
const VPS_ID = "env_vps" as EnvironmentId;
const WORKER_ID = "env_worker" as EnvironmentId;

function makeCandidate(
  environmentId: EnvironmentId,
  overrides: Partial<EchoMasterCandidate> = {},
): EchoMasterCandidate {
  return {
    environmentId,
    label: environmentId === LOCAL_ID ? "This machine" : "VPS Master",
    isPrimary: environmentId === LOCAL_ID,
    isConnected: true,
    hasPreparedConnection: true,
    ...overrides,
  };
}

describe("resolveEffectiveEchoMasterTarget", () => {
  it("selects local primary in auto mode when local runs as Master", () => {
    const resolved = resolveEffectiveEchoMasterTarget({
      preferredMasterEnvironmentId: null,
      candidates: [makeCandidate(LOCAL_ID), makeCandidate(VPS_ID)],
      probes: new Map<EnvironmentId, EchoMasterProbeInfo>([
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

  it("auto-selects a connected remote VPS Master when local desktop is in Worker mode", () => {
    const resolved = resolveEffectiveEchoMasterTarget({
      preferredMasterEnvironmentId: null,
      candidates: [
        makeCandidate(LOCAL_ID),
        makeCandidate(WORKER_ID, { label: "Build Box" }),
        makeCandidate(VPS_ID, { label: "Always-On VPS" }),
      ],
      probes: new Map<EnvironmentId, EchoMasterProbeInfo>([
        [LOCAL_ID, { status: "worker_only" }],
        [WORKER_ID, { status: "worker_only" }],
        [VPS_ID, { status: "master" }],
      ]),
      localEnvironmentDisabled: false,
      localRole: "worker",
    });

    expect(resolved).toEqual({
      kind: "environment",
      environmentId: VPS_ID,
      label: "Always-On VPS",
      isPrimary: false,
      isExplicit: false,
    });
  });

  it("auto-selects a connected remote VPS Master when local server is turned off (Client only)", () => {
    const resolved = resolveEffectiveEchoMasterTarget({
      preferredMasterEnvironmentId: null,
      candidates: [makeCandidate(VPS_ID, { label: "Prod VPS" })],
      probes: new Map<EnvironmentId, EchoMasterProbeInfo>([[VPS_ID, { status: "master" }]]),
      localEnvironmentDisabled: true,
      localRole: "off",
    });

    expect(resolved).toEqual({
      kind: "environment",
      environmentId: VPS_ID,
      label: "Prod VPS",
      isPrimary: false,
      isExplicit: false,
    });
  });

  it("strictly honors an explicit remote VPS Master pin even if temporarily offline", () => {
    const resolved = resolveEffectiveEchoMasterTarget({
      preferredMasterEnvironmentId: VPS_ID,
      candidates: [
        makeCandidate(LOCAL_ID),
        makeCandidate(VPS_ID, {
          label: "My VPS",
          isConnected: false,
          hasPreparedConnection: false,
        }),
      ],
      probes: new Map<EnvironmentId, EchoMasterProbeInfo>([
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
    const offResolved = resolveEffectiveEchoMasterTarget({
      preferredMasterEnvironmentId: null,
      candidates: [],
      probes: new Map(),
      localEnvironmentDisabled: true,
      localRole: "off",
    });
    expect(offResolved.kind).toBe("none");

    const workerResolved = resolveEffectiveEchoMasterTarget({
      preferredMasterEnvironmentId: null,
      candidates: [makeCandidate(LOCAL_ID)],
      probes: new Map<EnvironmentId, EchoMasterProbeInfo>([[LOCAL_ID, { status: "worker_only" }]]),
      localEnvironmentDisabled: false,
      localRole: "worker",
    });
    expect(workerResolved.kind).toBe("none");
  });
});
