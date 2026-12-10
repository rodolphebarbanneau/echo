import type { EnvironmentId } from "@echo/contracts";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

export type EchoLocalRole = "master" | "worker" | "off";

export type EchoMasterCapabilityStatus =
  | "unknown"
  | "checking"
  | "master"
  | "worker_only"
  | "offline"
  | "auth_error";

export interface EchoMasterProbeInfo {
  readonly status: EchoMasterCapabilityStatus;
  readonly masterEnvironmentId?: EnvironmentId;
  readonly reason?: string;
  readonly checkedAt?: number;
}

export interface EchoMasterCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPrimary: boolean;
  readonly isConnected: boolean;
  readonly hasPreparedConnection: boolean;
}

export type ResolvedEchoMasterTarget =
  | {
      readonly kind: "environment";
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly isPrimary: boolean;
      readonly isExplicit: boolean;
    }
  | {
      readonly kind: "primary-fallback";
      readonly label: string;
    }
  | {
      readonly kind: "none";
      readonly reason: string;
    };

const noopStorage: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

function resolveMasterStorage(): StateStorage {
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  return noopStorage;
}

interface EchoMasterState {
  /**
   * Explicitly selected Echo Master environment ID, or `null` for automatic selection
   * (uses local Master when enabled, or automatically discovers a connected remote Echo Master).
   */
  readonly preferredMasterEnvironmentId: EnvironmentId | null;
  readonly setPreferredMasterEnvironmentId: (environmentId: EnvironmentId | null) => void;
}

export const useEchoMasterStore = create<EchoMasterState>()(
  persist(
    (set) => ({
      preferredMasterEnvironmentId: null,
      setPreferredMasterEnvironmentId: (environmentId) =>
        set({ preferredMasterEnvironmentId: environmentId }),
    }),
    {
      name: "echo.master.selection.v1",
      version: 1,
      storage: createJSONStorage(resolveMasterStorage),
    },
  ),
);

/**
 * Pure deterministic selection of which connected T3 environment serves as this client's Echo Master.
 *
 * Rules:
 * 1. If the user explicitly pinned an environment (e.g. their VPS), always honor it — never silently
 *    fall back to a local server and cause split-brain state.
 * 2. In Auto mode (`preferredMasterEnvironmentId === null`):
 *    - Prefer a verified remote Echo Master whenever the local environment is disabled (`off`),
 *      running in Worker mode (`worker`), or confirmed `worker_only`.
 *    - Otherwise prefer the local primary when enabled and not `worker_only`.
 *    - If local is unavailable/disabled and no remote server is connected, return `kind: "none"`
 *      so the UI can guide the user to connect a remote Master or enable the local server.
 */
export function resolveEffectiveEchoMasterTarget(input: {
  readonly preferredMasterEnvironmentId: EnvironmentId | null;
  readonly candidates: ReadonlyArray<EchoMasterCandidate>;
  readonly probes: ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>;
  readonly localEnvironmentDisabled: boolean;
  readonly localRole: EchoLocalRole;
}): ResolvedEchoMasterTarget {
  const {
    preferredMasterEnvironmentId,
    candidates,
    probes,
    localEnvironmentDisabled,
    localRole,
  } = input;

  if (preferredMasterEnvironmentId !== null) {
    const match = candidates.find((c) => c.environmentId === preferredMasterEnvironmentId) ?? null;
    return {
      kind: "environment",
      environmentId: preferredMasterEnvironmentId,
      label: match?.label ?? preferredMasterEnvironmentId,
      isPrimary: match?.isPrimary ?? false,
      isExplicit: true,
    };
  }

  const localAllowedAsMaster = !localEnvironmentDisabled && localRole === "master";
  const primaryCandidate = candidates.find((c) => c.isPrimary) ?? null;
  const remoteCandidates = candidates.filter((c) => !c.isPrimary);

  if (localAllowedAsMaster && primaryCandidate) {
    const primaryProbe = probes.get(primaryCandidate.environmentId);
    if (primaryProbe?.status !== "worker_only") {
      return {
        kind: "environment",
        environmentId: primaryCandidate.environmentId,
        label: primaryCandidate.label,
        isPrimary: true,
        isExplicit: false,
      };
    }
  }

  // Prefer a verified connected remote Echo Master (e.g. always-on VPS).
  const verifiedConnectedRemote = remoteCandidates.find(
    (c) =>
      (c.isConnected || c.hasPreparedConnection) &&
      probes.get(c.environmentId)?.status === "master",
  );
  if (verifiedConnectedRemote) {
    return {
      kind: "environment",
      environmentId: verifiedConnectedRemote.environmentId,
      label: verifiedConnectedRemote.label,
      isPrimary: false,
      isExplicit: false,
    };
  }

  // Next, any connected remote environment that hasn't been ruled out as worker-only.
  const plausibleConnectedRemote = remoteCandidates.find(
    (c) =>
      (c.isConnected || c.hasPreparedConnection) &&
      probes.get(c.environmentId)?.status !== "worker_only",
  );
  if (plausibleConnectedRemote) {
    return {
      kind: "environment",
      environmentId: plausibleConnectedRemote.environmentId,
      label: plausibleConnectedRemote.label,
      isPrimary: false,
      isExplicit: false,
    };
  }

  // If a remote environment exists in the catalog (still connecting), wait on it when local cannot be Master.
  if (!localAllowedAsMaster) {
    const anyNonWorkerRemote = remoteCandidates.find(
      (c) => probes.get(c.environmentId)?.status !== "worker_only",
    );
    if (anyNonWorkerRemote) {
      return {
        kind: "environment",
        environmentId: anyNonWorkerRemote.environmentId,
        label: anyNonWorkerRemote.label,
        isPrimary: false,
        isExplicit: false,
      };
    }

    if (localRole === "worker") {
      return {
        kind: "none",
        reason:
          "This computer is in Worker mode. Connect to your remote Echo Master in Settings → Environments.",
      };
    }

    return {
      kind: "none",
      reason:
        "Local server is turned off and no remote Echo Master is connected. Add a remote server or turn on this computer's server in Settings → Environments.",
    };
  }

  // Local Master is allowed and T3's environment catalog hasn't hydrated the primary entry yet.
  return {
    kind: "primary-fallback",
    label: "This machine",
  };
}
