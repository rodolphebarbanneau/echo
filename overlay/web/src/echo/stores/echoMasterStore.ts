import type { EnvironmentId } from "@echo/contracts";
import { create } from "zustand";
import type { EchoHello } from "@echo/contracts";
import {
  PROFILE_KEY,
  WINDOW_KEY,
  emptyProfile,
  parseProfile,
  resumableSetup,
  safeLocation,
  readProfile,
  withEntry,
  windowSelection,
  writeProfile,
  type Setup,
  type Workspace,
  type WorkspaceProfile,
} from "./workspaceRegistry";

export type EchoLocalRole = "master" | "worker" | "off";

export type EchoMasterCapabilityStatus =
  | "unknown"
  | "checking"
  | "master"
  | "worker_only"
  | "offline"
  | "incompatible"
  | "auth_error";

export interface EchoMasterProbeInfo {
  readonly status: EchoMasterCapabilityStatus;
  readonly masterEnvironmentId?: EnvironmentId;
  readonly hello?: EchoHello;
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

// sessionStorage survives reloads. A device checkpoint also survives desktop
// restarts, where enabling a local execution service relaunches the application.
const WINDOW_SETUP = "echo.setup.v2";
const DETACHED = "!detached";
const PATH_PREFIX = "echo.workspaceLocation.v2.";

// A probe can finish after a later selection, cancellation or removal. Only
// the most recent request in this window may change the workspace or route.
let switchingTo: { readonly id: EnvironmentId } | undefined;

export function beginWorkspaceSwitch(id: EnvironmentId) {
  const intent = { id };
  switchingTo = intent;
  return () => switchingTo === intent;
}

export function cancelWorkspaceSwitch() {
  switchingTo = undefined;
}

export async function activateVerifiedWorkspace(
  id: EnvironmentId,
  verification: Promise<EchoMasterProbeInfo>,
  setup: Setup | null = null,
) {
  const isCurrent = beginWorkspaceSwitch(id);
  const probe = await verification;
  if (!isCurrent()) return null;
  const { hello } = probe;
  if (probe.status !== "master" || hello?.masterEnvironmentId !== id) {
    throw new Error(probe.reason ?? "Could not verify the workspace host.");
  }
  const previous = useEchoMasterStore.getState().profile.entries.find((entry) => entry.id === id);
  const activated = selectWorkspace(id, setup, {
    name: hello.workspaceName || previous?.name || "Workspace",
    icon: hello.workspaceIcon ?? null,
    lastConnectedAt: Date.now(),
  });
  return activated ? workspacePath(previous) : null;
}

export function clearWindowSelection() {
  cancelWorkspaceSwitch();
  window.sessionStorage.removeItem(WINDOW_KEY);
  window.sessionStorage.removeItem(WINDOW_SETUP);
}

export function rememberWindowPath(id: string, path: string) {
  try {
    window.sessionStorage.setItem(PATH_PREFIX + id, safeLocation(path));
  } catch {
    /* The device registry retains the last location. */
  }
}

export function workspacePath(entry?: Workspace) {
  if (!entry) return "/echo";
  try {
    return safeLocation(window.sessionStorage.getItem(PATH_PREFIX + entry.id) ?? entry.path);
  } catch {
    return safeLocation(entry.path);
  }
}
function initialState() {
  try {
    if (typeof window !== "undefined") {
      const stored = readProfile(window.localStorage);
      const pinned = window.sessionStorage.getItem(WINDOW_KEY);
      const detached =
        pinned === DETACHED || (!!pinned && !stored.entries.some((entry) => entry.id === pinned));
      const preferredMasterEnvironmentId = detached ? null : windowSelection(stored, pinned);
      const pending = window.sessionStorage.getItem(WINDOW_SETUP);
      const checkpoint = pending
        ? parseProfile(JSON.stringify({ ...stored, setup: JSON.parse(pending) })).setup
        : !pinned && window.desktopBridge
          ? stored.setup
          : null;
      const setup = resumableSetup(checkpoint, preferredMasterEnvironmentId);
      const profile = {
        ...stored,
        setup,
        detached: detached || (!preferredMasterEnvironmentId && stored.detached),
      };
      if (preferredMasterEnvironmentId)
        window.sessionStorage.setItem(WINDOW_KEY, preferredMasterEnvironmentId);
      if (setup) window.sessionStorage.setItem(WINDOW_SETUP, JSON.stringify(setup));
      else if (pending) window.sessionStorage.removeItem(WINDOW_SETUP);
      return { profile, preferredMasterEnvironmentId, damaged: false };
    }
  } catch {
    return { profile: emptyProfile, preferredMasterEnvironmentId: null, damaged: true };
  }
  return { profile: emptyProfile, preferredMasterEnvironmentId: null, damaged: false };
}

export const useEchoMasterStore = create(() => initialState());

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== PROFILE_KEY) return;
    try {
      const profile = readProfile(window.localStorage);
      // A different window may change the default for new windows. Keep this one pinned.
      const prior = useEchoMasterStore.getState();
      const pinned = prior.preferredMasterEnvironmentId;
      const pending = prior.profile.setup;
      const removedSetup = pending && "id" in pending && wasRemoved(pending.id, profile);
      if (switchingTo && wasRemoved(switchingTo.id, profile)) cancelWorkspaceSwitch();
      if (removedSetup) window.sessionStorage.removeItem(WINDOW_SETUP);
      if (pinned && !profile.entries.some((entry) => entry.id === pinned)) {
        cancelWorkspaceSwitch();
        window.sessionStorage.setItem(WINDOW_KEY, DETACHED);
        window.sessionStorage.removeItem(PATH_PREFIX + pinned);
        window.sessionStorage.removeItem(WINDOW_SETUP);
        useEchoMasterStore.setState({
          profile: { ...profile, detached: true, setup: null },
          preferredMasterEnvironmentId: null,
        });
        return;
      }
      useEchoMasterStore.setState({
        profile: {
          ...profile,
          detached: prior.profile.detached,
          setup: removedSetup ? null : pending,
        },
      });
    } catch {
      useEchoMasterStore.setState({ damaged: true });
    }
  });
}

// The storage event from a sibling window can arrive after a probe or metadata
// update finishes. Check the latest list synchronously before writing it back.
function wasRemoved(id: EnvironmentId, latest: WorkspaceProfile) {
  return (
    useEchoMasterStore.getState().profile.entries.some((entry) => entry.id === id) &&
    !latest.entries.some((entry) => entry.id === id)
  );
}

function updateProfile(
  change: (profile: WorkspaceProfile) => WorkspaceProfile | null,
  activate = false,
  setPending = false,
) {
  try {
    const prior = useEchoMasterStore.getState();
    const stored = readProfile(window.localStorage);
    const changed = change(stored);
    if (!changed) return false;
    const setup = setPending ? changed.setup : prior.profile.setup;
    const profile = {
      ...changed,
      setup,
      detached: activate ? !changed.selected : prior.profile.detached,
    };
    if (setPending) {
      if (setup) window.sessionStorage.setItem(WINDOW_SETUP, JSON.stringify(setup));
      else window.sessionStorage.removeItem(WINDOW_SETUP);
    }
    const checkpoint =
      window.desktopBridge &&
      setPending &&
      (setup || JSON.stringify(stored.setup) === JSON.stringify(prior.profile.setup))
        ? setup
        : setPending
          ? stored.setup
          : changed.setup;
    writeProfile(window.localStorage, {
      ...changed,
      setup: resumableSetup(checkpoint, changed.selected),
    });
    if (activate) {
      window.sessionStorage.setItem(WINDOW_KEY, profile.selected ?? DETACHED);
    }
    useEchoMasterStore.setState({
      profile,
      ...(activate ? { preferredMasterEnvironmentId: profile.selected } : {}),
    });
    return true;
  } catch {
    useEchoMasterStore.setState({ damaged: true });
    if (activate || setPending)
      throw new Error("Could not save your workspace list. Check storage on this device.");
    return false;
  }
}

export function rememberWorkspace(id: EnvironmentId, entry: Partial<Omit<Workspace, "id">>) {
  updateProfile((profile) => (wasRemoved(id, profile) ? null : withEntry(profile, id, entry)));
}

export function selectWorkspace(
  id: EnvironmentId,
  setup: Setup | null = null,
  metadata: Partial<Omit<Workspace, "id">> = {},
) {
  cancelWorkspaceSwitch();
  return updateProfile(
    (profile) =>
      wasRemoved(id, profile)
        ? null
        : { ...withEntry(profile, id, metadata), selected: id, detached: false, setup },
    true,
    true,
  );
}

export function saveSetup(setup: Setup | null) {
  cancelWorkspaceSwitch();
  updateProfile((profile) => ({ ...profile, setup }), false, true);
}

export function forgetWorkspace(id: EnvironmentId) {
  cancelWorkspaceSwitch();
  const active = useEchoMasterStore.getState().preferredMasterEnvironmentId === id;
  updateProfile(
    (profile) => ({
      ...profile,
      entries: profile.entries.filter((entry) => entry.id !== id),
      selected: profile.selected === id ? null : profile.selected,
      detached: profile.selected === id || profile.detached,
      setup:
        profile.setup && "id" in profile.setup && profile.setup.id === id ? null : profile.setup,
    }),
    false,
  );
  window.sessionStorage.removeItem(PATH_PREFIX + id);
  if (active) {
    window.sessionStorage.setItem(WINDOW_KEY, DETACHED);
    window.sessionStorage.removeItem(WINDOW_SETUP);
    useEchoMasterStore.setState(({ profile }) => ({
      profile: { ...profile, detached: true, setup: null },
      preferredMasterEnvironmentId: null,
    }));
  }
}

export function resolveEffectiveEchoMasterTarget(input: {
  readonly preferredMasterEnvironmentId: EnvironmentId | null;
  readonly candidates: ReadonlyArray<EchoMasterCandidate>;
  readonly probes: ReadonlyMap<EnvironmentId, EchoMasterProbeInfo>;
  readonly localEnvironmentDisabled: boolean;
  readonly localRole: EchoLocalRole;
}): ResolvedEchoMasterTarget {
  const { preferredMasterEnvironmentId, candidates, probes, localEnvironmentDisabled, localRole } =
    input;

  if (preferredMasterEnvironmentId !== null) {
    const match = candidates.find((c) => c.environmentId === preferredMasterEnvironmentId) ?? null;
    return {
      kind: "environment",
      environmentId: preferredMasterEnvironmentId,
      label: match?.label ?? "Saved workspace",
      isPrimary: match?.isPrimary ?? false,
      isExplicit: true,
    };
  }

  const localAllowedAsMaster = !localEnvironmentDisabled && localRole === "master";
  const primaryCandidate = candidates.find((c) => c.isPrimary) ?? null;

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

  if (!localAllowedAsMaster || primaryCandidate) {
    return { kind: "none", reason: "Choose a workspace to connect this device." };
  }

  // Local Master is allowed and T3's environment catalog hasn't hydrated the primary entry yet.
  return {
    kind: "primary-fallback",
    label: "This machine",
  };
}
