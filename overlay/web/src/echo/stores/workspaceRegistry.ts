import type { EnvironmentId } from "@echo/contracts";

export const PROFILE_KEY = "echo.workspaces.v2";
export const LEGACY_KEY = "echo.master.selection.v1";
export const WINDOW_KEY = "echo.activeWorkspace.v2";
export type StoragePort = Pick<Storage, "getItem" | "removeItem" | "setItem">;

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
  | { kind: "create"; id: EnvironmentId; name: string }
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

const validId = (id: unknown): id is EnvironmentId =>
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
        !validId(entry?.id) ||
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
  const setup = profile.setup;
  if (
    setup !== null &&
    (!setup ||
      !["create", "enroll", "agents", "connect", "worker", "verify"].includes(setup.kind) ||
      (setup.kind !== "worker" && setup.kind !== "connect" && !validId(setup.id)) ||
      (setup.kind === "create" && (typeof setup.name !== "string" || !setup.name.trim())))
  ) {
    throw new Error("Cannot resume workspace setup.");
  }
  return profile;
}

export function writeProfile(storage: StoragePort, next: WorkspaceProfile) {
  const raw = JSON.stringify(next);
  parseProfile(raw);
  const old = storage.getItem(PROFILE_KEY);
  if (old === raw) return;
  if (old !== null) {
    parseProfile(old);
    storage.setItem(PROFILE_KEY + ".previous", old);
  }
  storage.setItem(PROFILE_KEY, raw);
  if (storage.getItem(PROFILE_KEY) !== raw) throw new Error("Could not save your workspace list.");
}

export function readProfile(storage: StoragePort): WorkspaceProfile {
  const raw = storage.getItem(PROFILE_KEY);
  const legacy = storage.getItem(LEGACY_KEY);
  if (raw !== null) {
    const current = parseProfile(raw);
    if (legacy !== null && storage.getItem(LEGACY_KEY + ".backup") === legacy)
      storage.removeItem(LEGACY_KEY);
    return current;
  }
  if (legacy === null) {
    if (
      storage.getItem(PROFILE_KEY + ".previous") !== null ||
      storage.getItem(LEGACY_KEY + ".backup") !== null
    ) {
      throw new Error("Workspace list is missing. Restore your previous list.");
    }
    return emptyProfile;
  }
  const parsed = JSON.parse(legacy);
  const selected: unknown = parsed?.state?.preferredMasterEnvironmentId;
  if (parsed?.version !== 1 || (selected !== null && !validId(selected)))
    throw new Error("Invalid previous workspace selection.");
  const migrated = { ...emptyProfile, selected, entries: selected ? [workspace(selected)] : [] };
  storage.setItem(LEGACY_KEY + ".backup", legacy);
  writeProfile(storage, migrated);
  storage.removeItem(LEGACY_KEY);
  return migrated;
}

export function recoverProfile(storage: StoragePort, reset: boolean) {
  const key = storage.getItem(PROFILE_KEY) !== null ? PROFILE_KEY : LEGACY_KEY;
  const damaged = storage.getItem(key);
  if (damaged) storage.setItem(key + ".damaged." + Date.now(), damaged);
  const raw = storage.getItem(PROFILE_KEY + ".previous");
  if (reset || raw) {
    // A previous list may predate cancellation or revocation. Never replay a
    // machine authorization just because the user restored the workspace list.
    const restored =
      !reset && raw ? { ...parseProfile(raw), setup: null } : { ...emptyProfile, detached: true };
    storage.setItem(PROFILE_KEY, JSON.stringify(restored));
    storage.removeItem(LEGACY_KEY);
  } else {
    const backup = storage.getItem(LEGACY_KEY + ".backup");
    if (!backup) throw new Error("No earlier list is available. Reconnect your workspaces.");
    storage.setItem(LEGACY_KEY, backup);
    storage.removeItem(PROFILE_KEY);
  }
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
