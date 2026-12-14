import { describe, expect, it } from "vite-plus/test";
import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts";
import {
  executionLabel,
  matchExecutionSession,
  readReceipts,
  receiptKey,
  recordReceipt,
} from "./executionReceipts";

const label = executionLabel("11111111-2222-4333-8444-555555555555");
const other = executionLabel("aaaaaaaa-2222-4333-8444-555555555555");
const entry = {
  sessionId: "execution" as AuthSessionId,
  subject: "one-time-token",
  current: false,
  method: "bearer-access-token",
  client: { deviceType: "bot", label },
  scopes: ["orchestration:read", "orchestration:operate"],
} as const;

describe("execution session cleanup", () => {
  it("uses only local, workspace-specific grant labels and keeps rotated sessions identifiable", () => {
    const writes = new Map<string, string>();
    const storage = {
      getItem: (name: string) => writes.get(name) ?? null,
      setItem: (name: string, value: string) => {
        writes.set(name, value);
      },
    };
    const machine = "desktop" as EnvironmentId;
    const workspace = "workspace" as EnvironmentId;
    const key = receiptKey(workspace, machine);
    for (const id of ["invalid", "Echo Master", label, other, label])
      recordReceipt(key, id, storage);
    expect(readReceipts(key, storage)).toEqual([label, other]);
    expect(readReceipts(receiptKey(machine, workspace), storage)).toEqual([]);
    expect(readReceipts(receiptKey(workspace, "another" as EnvironmentId), storage)).toEqual([]);
    storage.setItem(key, "corrupt");
    expect(readReceipts(key, storage)).toEqual([]);
  });

  it("targets a single scoped execution session, leaving independent clients alone", () => {
    const another = {
      ...entry,
      sessionId: "another" as AuthSessionId,
      client: { ...entry.client, label: other },
    };
    const sessions = [another, entry];
    expect(matchExecutionSession(sessions, [label])).toEqual({ sessionId: entry.sessionId, label });
    expect(
      matchExecutionSession(
        [
          {
            ...entry,
            permissions: [...entry.scopes, "filesystem:read", "source-control:write"],
          },
        ],
        [label],
      ),
    ).toEqual({ sessionId: entry.sessionId, label });
    expect(matchExecutionSession(sessions, [])).toBeNull();
    expect(
      matchExecutionSession([entry, { ...another, client: entry.client }], [label]),
    ).toBeNull();
    expect(
      matchExecutionSession([entry, { ...another, sessionId: entry.sessionId }], [label]),
    ).toBeNull();
  });

  it("rejects ambiguous, legacy, privileged and native-device sessions", () => {
    for (const candidate of [
      { ...entry, current: true },
      { ...entry, method: "browser-session-cookie" },
      { ...entry, method: "dpop-access-token" },
      { ...entry, subject: "desktop-bootstrap" },
      { ...entry, client: { ...entry.client, deviceType: "desktop" } },
      { ...entry, client: { ...entry.client, label: "Echo Master" } },
      { ...entry, scopes: ["orchestration:read"] },
      { ...entry, permissions: [...entry.scopes, "access:write"] },
    ] as const) {
      expect(matchExecutionSession([candidate], [label, "Echo Master"])).toBeNull();
    }
  });
});
