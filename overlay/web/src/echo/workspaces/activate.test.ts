import type { EchoHello, EnvironmentId } from "@echo/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  activateVerifiedWorkspace,
  forgetWorkspace,
  rememberWorkspace,
  saveSetup,
  selectWorkspace,
  useEchoMasterStore,
  type EchoMasterProbeInfo,
} from "../stores/echoMasterStore";
import { emptyProfile, readProfile, withEntry, writeProfile } from "../stores/workspaceRegistry";

const first = "env-first" as EnvironmentId;
const second = "env-second" as EnvironmentId;
function host(id: EnvironmentId): EchoMasterProbeInfo {
  return { status: "master", hello: { masterEnvironmentId: id } as EchoHello };
}
function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
}

beforeEach(() => {
  vi.stubGlobal("window", { localStorage: storage(), sessionStorage: storage() });
  useEchoMasterStore.setState({
    preferredMasterEnvironmentId: null,
    profile: emptyProfile,
    damaged: false,
  });
  rememberWorkspace(first, { name: "One" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("ignores an earlier successful verification even if it finishes last", async () => {
  const delayed = Promise.withResolvers<EchoMasterProbeInfo>();
  const slow = activateVerifiedWorkspace(first, delayed.promise);
  expect(await activateVerifiedWorkspace(second, Promise.resolve(host(second)))).toBe("/echo");
  delayed.resolve(host(first));
  expect(await slow).toBeNull();
  expect(useEchoMasterStore.getState().preferredMasterEnvironmentId).toBe(second);
});

it("does not restore forgotten hosts or override cancelled setup", async () => {
  const pending = activateVerifiedWorkspace(first, Promise.resolve(host(first)));
  forgetWorkspace(first);
  expect(await pending).toBeNull();
  const next = activateVerifiedWorkspace(first, Promise.resolve(host(first)));
  saveSetup(null);
  expect(await next).toBeNull();
  expect(useEchoMasterStore.getState().profile.entries).toEqual([]);
});

it("honors a sibling's removal before the storage event reaches this window", async () => {
  const pending = activateVerifiedWorkspace(first, Promise.resolve(host(first)));
  writeProfile(window.localStorage, { ...emptyProfile, detached: true });
  rememberWorkspace(first, { name: "Delayed metadata" });
  expect(await pending).toBeNull();
  expect(readProfile(window.localStorage).entries).toEqual([]);
  expect(useEchoMasterStore.getState().preferredMasterEnvironmentId).toBeNull();
});

it("drops another window's device enrollment checkpoint when the desktop default changes", () => {
  vi.stubGlobal("window", { ...window, desktopBridge: {} });
  writeProfile(window.localStorage, {
    ...withEntry(emptyProfile, first, {}),
    selected: first,
    setup: { kind: "enroll", id: first },
  });
  selectWorkspace(second);
  expect(readProfile(window.localStorage)).toMatchObject({ selected: second, setup: null });
  selectWorkspace(first, { kind: "enroll", id: first });
  expect(readProfile(window.localStorage).setup).toEqual({ kind: "enroll", id: first });
});

it("keeps the existing selection on a mismatched host identity", async () => {
  await activateVerifiedWorkspace(first, Promise.resolve(host(first)));
  await expect(activateVerifiedWorkspace(second, Promise.resolve(host(first)))).rejects.toThrow(
    "verify",
  );
  expect(useEchoMasterStore.getState().preferredMasterEnvironmentId).toBe(first);
});
