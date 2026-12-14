import type { EnvironmentId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  PROFILE_KEY,
  V1_SELECTION_KEY,
  emptyProfile,
  parseProfile,
  parseSetup,
  readProfile,
  recoverProfile,
  resumableSetup,
  safeLocation,
  upgradeV1Selection,
  windowSelection,
  withEntry,
  writeProfile,
} from "./workspaceRegistry";

const local = "env-local" as EnvironmentId;
const remote = "env-remote" as EnvironmentId;
function device() {
  const values = new Map<string, string>();
  return {
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
  };
}

describe("workspace profile", () => {
  it("starts unconfigured and does not manufacture a host", () => {
    const storage = device();
    expect(readProfile(storage)).toEqual(emptyProfile);
    expect(storage.getItem(PROFILE_KEY)).toBeNull();
  });

  it("backs up an existing remote selection before migrating and recovers after interruption", () => {
    const storage = device();
    const previous = JSON.stringify({
      state: { preferredMasterEnvironmentId: remote },
      version: 1,
    });
    storage.setItem(V1_SELECTION_KEY, previous);
    const migrated = readProfile(storage);
    expect(storage.getItem(V1_SELECTION_KEY + ".backup")).toBe(previous);
    expect(storage.getItem(V1_SELECTION_KEY)).toBeNull();
    expect(migrated.selected).toBe(remote);
    storage.setItem(V1_SELECTION_KEY, previous);
    expect(readProfile(storage)).toEqual(migrated);
    expect(storage.getItem(V1_SELECTION_KEY)).toBeNull();
    const both = withEntry(migrated, local, { name: "Personal" });
    writeProfile(storage, both);
    expect(readProfile(storage).selected).toBe(remote);
    expect(windowSelection(both, local)).toBe(local);
    expect(windowSelection(both, null)).toBe(remote);
    expect(windowSelection(both, "unknown")).toBe(remote);
  });

  it("validates the old selection before migration and verifies both writes before cleanup", () => {
    const selection = JSON.stringify({
      version: 1,
      state: { preferredMasterEnvironmentId: remote },
    });
    const preview = upgradeV1Selection(selection);
    expect(preview).toMatchObject({ selected: remote, setup: null, entries: [{ id: remote }] });
    for (const failedKey of [V1_SELECTION_KEY + ".backup", PROFILE_KEY]) {
      const storage = device();
      storage.setItem(V1_SELECTION_KEY, selection);
      const interrupted = {
        ...storage,
        setItem(key: string, value: string) {
          if (key !== failedKey) storage.setItem(key, value);
        },
      };
      expect(() => readProfile(interrupted)).toThrow("Could not save");
      expect(storage.getItem(V1_SELECTION_KEY)).toBe(selection);
      expect(storage.getItem(PROFILE_KEY)).toBeNull();
      expect(readProfile(storage)).toEqual(preview);
      expect(storage.getItem(V1_SELECTION_KEY)).toBeNull();
    }
  });

  it("leaves a damaged list in place if its single-host backup is invalid", () => {
    const storage = device();
    storage.setItem(PROFILE_KEY, "{");
    storage.setItem(V1_SELECTION_KEY + ".backup", '{"version":1,"state":{}}');
    expect(() => recoverProfile(storage, false)).toThrow("Invalid previous workspace selection");
    expect(storage.getItem(PROFILE_KEY)).toBe("{");
    expect(storage.getItem(V1_SELECTION_KEY)).toBeNull();
    const backup = JSON.stringify({ version: 1, state: { preferredMasterEnvironmentId: remote } });
    storage.setItem(V1_SELECTION_KEY + ".backup", backup);
    expect(recoverProfile(storage, false)).toEqual(upgradeV1Selection(backup));
    expect(storage.getItem(V1_SELECTION_KEY + ".backup")).toBe(backup);
  });

  it("restores only known locations and never copies invitation data", () => {
    for (const unsafe of [
      "//server",
      "/echo#token=private",
      "/pair",
      "/echo?pair=abc",
      "/echo/../pair",
      "https://example.test/",
    ]) {
      expect(safeLocation(unsafe)).toBe("/echo");
    }
    const a = withEntry(emptyProfile, local, { path: "/echo/orbit" });
    const b = withEntry(a, remote, { path: "/echo/spaces/one" });
    expect(withEntry(b, local, { name: "Renamed" }).entries.map((entry) => entry.path)).toEqual([
      "/echo/orbit",
      "/echo/spaces/one",
    ]);
  });

  it("round trips restart intents using stable IDs and no credentials", () => {
    const storage = device();
    for (const kind of ["verify", "enroll", "agents"] as const) {
      const setup = { kind, id: remote };
      writeProfile(storage, { ...emptyProfile, setup });
      expect(readProfile(storage).setup).toEqual(setup);
    }
  });

  it("resumes the chosen agent profiles and keeps older pending creations separate", () => {
    const storage = device();
    const create = { kind: "create", id: local, name: "Personal" } as const;
    for (const agentProfile of ["system", "workspace"] as const) {
      const setup = { ...create, agentProfile };
      writeProfile(storage, { ...emptyProfile, setup });
      expect(resumableSetup(readProfile(storage).setup, remote)).toEqual(setup);
      expect(resumableSetup(parseSetup(JSON.stringify(setup)), null)).toEqual(setup);
    }
    const legacy = { ...create, agentProfile: "workspace" };
    expect(parseSetup(JSON.stringify(create))).toEqual(legacy);
    expect(parseProfile(JSON.stringify({ ...emptyProfile, setup: create })).setup).toEqual(legacy);
    for (const agentProfile of [null, true, "unknown"]) {
      expect(() => parseSetup(JSON.stringify({ ...create, agentProfile }))).toThrow(
        "Cannot resume workspace setup.",
      );
    }
  });

  it("only resumes access setup on the intended host and never from a recovered list", () => {
    const storage = device();
    const setup = { kind: "enroll", id: remote } as const;
    expect(resumableSetup(setup, local)).toBeNull();
    expect(resumableSetup(setup, remote)).toEqual(setup);
    expect(resumableSetup({ kind: "agents", id: remote }, null)).toBeNull();
    expect(resumableSetup({ kind: "verify", id: remote }, local)).toEqual({
      kind: "verify",
      id: remote,
    });
    const saved = { ...withEntry(emptyProfile, remote, {}), selected: remote };
    writeProfile(storage, { ...saved, setup });
    writeProfile(storage, saved);
    storage.setItem(PROFILE_KEY, "{");
    expect(recoverProfile(storage, false)).toEqual(saved);
  });

  it("never overwrites a malformed or newer profile, or resolves an unknown selection as fresh", () => {
    const storage = device();
    for (const invalid of [
      "{",
      "null",
      '{"version":3}',
      JSON.stringify({ ...emptyProfile, selected: local }),
    ]) {
      storage.setItem(PROFILE_KEY, invalid);
      expect(() => readProfile(storage)).toThrow();
      expect(() => writeProfile(storage, emptyProfile)).toThrow();
      expect(storage.getItem(PROFILE_KEY)).toBe(invalid);
    }
    expect(recoverProfile(storage, true).detached).toBe(true);
    const saved = withEntry(emptyProfile, local, {});
    expect(() =>
      parseProfile(JSON.stringify({ ...saved, entries: [...saved.entries, ...saved.entries] })),
    ).toThrow();
    writeProfile(storage, saved);
    writeProfile(storage, withEntry(saved, remote, {}));
    storage.removeItem(PROFILE_KEY);
    expect(() => readProfile(storage)).toThrow();
    expect(recoverProfile(storage, false)).toEqual(saved);
  });
});
