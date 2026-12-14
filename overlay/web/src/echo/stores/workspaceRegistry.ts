import type { EnvironmentId } from "@echo/contracts";

export const PROFILE_KEY = "echo.workspaces.v2";
export const V1_SELECTION_KEY = "echo.master.selection.v1";
const SELECTION_BACKUP = V1_SELECTION_KEY + ".backup";
const PREVIOUS_PROFILE = PROFILE_KEY + ".previous";
export const WINDOW_KEY = "echo.activeWorkspace.v2";
type StoragePort = Pick<Storage, "getItem" | "removeItem" | "setItem">;

export interface Workspace {
  readonly id: EnvironmentId;
  readonly name: string;
  readonly icon: string | null;
  readonly host: string;
  readonly lastConnectedAt: number | null;
  readonly path: string;
  readonly showGettingStarted?: boolean;
  readonly dismissed: readonly string[];
}

export type Setup =
  | { kind: "create"; id: EnvironmentId; name: string; agentProfile?: "system" | "workspace" }
  | { kind: "enroll" | "agents" | "verify"; id: EnvironmentId }
  | { kind: "worker" }
  | { kind: "connect" };

// Verification and creation can target an additional workspace, but execution
// consent and provider setup belong to exactly the selected workspace.
export function resumableSetup(setup: Setup | null, selected: EnvironmentId | null) {
  if ((setup?.kind === "enroll" || setup?.kind === "agents") && setup.id !== selected) return null;
  return setup;
}

export interface WorkspaceProfile {
  readonly version: 2;
  readonly selected: EnvironmentId | null;
  readonly entries: readonly Workspace[];
  readonly setup: Setup | null;
  /** Explicitly disconnected. Never reopen the primary behind the user's back. */
  readonly detached: boolean;
}

export const emptyProfile: WorkspaceProfile = {
  version: 2,
  selected: null,
  entries: [],
  setup: null,
  detached: false,
};

export function workspace(id: EnvironmentId, name = "Workspace"): Workspace {
  return { id, name, icon: null, host: "", lastConnectedAt: null, path: "/echo", dismissed: [] };
}

const isEnvironmentId = (id: unknown): id is EnvironmentId =>
  typeof id === "string" && /^[\w.:-]{1,256}$/u.test(id);

export function safeLocation(path: string) {
  // Never store a query, fragment, pairing URL or redirect destination.
  return /^\/echo(?:\/[\w.:%~-]+)*\/?$/u.test(path) && !path.includes("..") && path.length <= 2048
    ? path
    : "/echo";
}

export function parseProfile(raw: string): WorkspaceProfile {
  const profile: WorkspaceProfile = JSON.parse(raw);
  if (
    profile?.version !== 2 ||
    !Array.isArray(profile.entries) ||
    typeof profile.detached !== "boolean" ||
    profile.entries.some(
      (entry) =>
        !isEnvironmentId(entry?.id) ||
        typeof entry.name !== "string" ||
        !entry.name.trim() ||
        typeof entry.host !== "string" ||
        (entry.icon !== null && typeof entry.icon !== "string") ||
        (entry.lastConnectedAt !== null && !Number.isSafeInteger(entry.lastConnectedAt)) ||
        typeof entry.path !== "string" ||
        entry.path !== safeLocation(entry.path) ||
        (entry.showGettingStarted !== undefined && typeof entry.showGettingStarted !== "boolean") ||
        !Array.isArray(entry.dismissed) ||
        !entry.dismissed.every((s: unknown) => typeof s === "string"),
    ) ||
    new Set(profile.entries.map(({ id }) => id)).size !== profile.entries.length ||
    (profile.selected !== null && !profile.entries.some(({ id }) => id === profile.selected))
  ) {
    throw new Error("Cannot read the workspace list on this device.");
  }
  return { ...profile, setup: validateSetup(profile.setup) };
}

function validateSetup(setup: Setup | null): Setup | null {
  if (
    setup !== null &&
    (!setup ||
      !["create", "enroll", "agents", "connect", "worker", "verify"].includes(setup.kind) ||
      (setup.kind !== "worker" && setup.kind !== "connect" && !isEnvironmentId(setup.id)) ||
      (setup.kind === "create" &&
        (typeof setup.name !== "string" ||
          !setup.name.trim() ||
          (setup.agentProfile !== undefined &&
            setup.agentProfile !== "system" &&
            setup.agentProfile !== "workspace"))))
  ) {
    throw new Error("Cannot resume workspace setup.");
  }
  // Creations saved before the profile choice always used separate CLI profiles.
  if (setup?.kind === "create" && setup.agentProfile === undefined)
    return { ...setup, agentProfile: "workspace" };
  return setup;
}

export function parseSetup(raw: string): Setup | null {
  return validateSetup(JSON.parse(raw));
}

function writeVerified(storage: StoragePort, key: string, value: string) {
  storage.setItem(key, value);
  if (storage.getItem(key) !== value) throw new Error("Could not save your workspace list.");
}

export function writeProfile(storage: StoragePort, next: WorkspaceProfile) {
  const raw = JSON.stringify(next);
  parseProfile(raw);
  const old = storage.getItem(PROFILE_KEY);
  if (old === raw) return;
  if (old !== null) {
    parseProfile(old);
    writeVerified(storage, PREVIOUS_PROFILE, old);
  }
  writeVerified(storage, PROFILE_KEY, raw);
}

/** Preview a single-host selection upgrade without modifying storage or initiating setup. */
export function upgradeV1Selection(raw: string): WorkspaceProfile {
  const parsed = JSON.parse(raw);
  const selected: unknown = parsed?.state?.preferredMasterEnvironmentId;
  if (parsed?.version !== 1 || (selected !== null && !isEnvironmentId(selected)))
    throw new Error("Invalid previous workspace selection.");
  return { ...emptyProfile, selected, entries: selected ? [workspace(selected)] : [] };
}

export function readProfile(storage: StoragePort): WorkspaceProfile {
  const raw = storage.getItem(PROFILE_KEY);
  const selection = storage.getItem(V1_SELECTION_KEY);
  if (raw !== null) {
    const current = parseProfile(raw);
    // Finish an interrupted upgrade only when the old bytes are safely backed up.
    if (selection !== null && storage.getItem(SELECTION_BACKUP) === selection)
      storage.removeItem(V1_SELECTION_KEY);
    return current;
  }
  if (selection === null) {
    if (storage.getItem(PREVIOUS_PROFILE) !== null || storage.getItem(SELECTION_BACKUP) !== null) {
      throw new Error("Workspace list is missing. Restore your previous list.");
    }
    return emptyProfile;
  }
  const migrated = upgradeV1Selection(selection);
  writeVerified(storage, SELECTION_BACKUP, selection);
  writeProfile(storage, migrated);
  storage.removeItem(V1_SELECTION_KEY);
  return migrated;
}

function previousProfile(storage: StoragePort): WorkspaceProfile {
  const raw = storage.getItem(PREVIOUS_PROFILE);
  // A previous list may predate cancellation or revocation. Never replay a
  // machine authorization just because the user restored the workspace list.
  if (raw !== null) return { ...parseProfile(raw), setup: null };
  const backup = storage.getItem(SELECTION_BACKUP);
  if (backup === null) throw new Error("No earlier list is available. Reconnect your workspaces.");
  return upgradeV1Selection(backup);
}

export function recoverProfile(storage: StoragePort, reset: boolean) {
  // Validate the replacement before touching either source. A failed restore
  // must leave the original profile available for the next recovery attempt.
  const restored = reset ? { ...emptyProfile, detached: true } : previousProfile(storage);
  const key = storage.getItem(PROFILE_KEY) !== null ? PROFILE_KEY : V1_SELECTION_KEY;
  const damaged = storage.getItem(key);
  if (damaged !== null) writeVerified(storage, key + ".damaged." + Date.now(), damaged);
  writeVerified(storage, PROFILE_KEY, JSON.stringify(restored));
  storage.removeItem(V1_SELECTION_KEY);
  return readProfile(storage);
}

export function windowSelection(profile: WorkspaceProfile, current: string | null) {
  return profile.entries.find((entry) => entry.id === current)?.id ?? profile.selected;
}

export function withEntry(
  profile: WorkspaceProfile,
  id: EnvironmentId,
  update: Partial<Omit<Workspace, "id">>,
) {
  const prior = profile.entries.find((entry) => entry.id === id);
  const changed = { ...(prior ?? workspace(id)), ...update };
  return {
    ...profile,
    entries: prior
      ? profile.entries.map((entry) => (entry.id === id ? changed : entry))
      : [...profile.entries, changed],
  };
}
