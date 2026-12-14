import { emptyEchoState } from "@echo/client/sync";
import type {
  EnvironmentId,
  FleetEnvironment,
  IsoDateTime,
  ProjectId,
  SpaceId,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildCheckContext,
  checkDraft,
  defaultVerifierFieldsState,
  saveCheckDraft,
} from "./checkContext";

const spaceId = "alpha" as SpaceId;
const projectId = "repo" as ProjectId;
const hostId = "host" as EnvironmentId;
const workerId = "worker" as EnvironmentId;

function environment(
  environmentId: EnvironmentId,
  role: FleetEnvironment["role"],
): FleetEnvironment {
  return {
    environmentId,
    name: environmentId,
    role,
    endpointUrl: "http://127.0.0.1:3773",
    sessionSecretRef: "local",
    scopes: [],
    status: "connected",
    t3Version: "1.0",
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  };
}

function context() {
  const member = (environmentId: EnvironmentId) => ({
    spaceId,
    project: { environmentId, projectId },
    addedAt: "2026-03-01T00:00:00.000Z" as IsoDateTime,
  });
  return buildCheckContext(
    {
      ...emptyEchoState(),
      members: [member(hostId), member(hostId), member(workerId)],
      environments: new Map([
        [hostId, environment(hostId, "master")],
        [workerId, environment(workerId, "worker")],
      ]),
    },
    spaceId,
    [],
    [],
  );
}

describe("goal check targets", () => {
  it("deduplicates within one environment while preserving same-named projects on other environments", () => {
    const { targetOptions } = context();
    expect(targetOptions.map((option) => option.environmentId)).toEqual([hostId, workerId]);
    expect(targetOptions[0]!.key).not.toBe(targetOptions[1]!.key);
  });

  it("does not retarget a stale or worker command to the first repository", () => {
    const { targetOptions, resolveVerifierDraft } = context();
    const command = {
      ...defaultVerifierFieldsState(),
      verifierKind: "command" as const,
      executable: "demo",
    };
    expect(resolveVerifierDraft({ ...command, targetKey: targetOptions[0]!.key })).toMatchObject({
      ok: true,
      config: { kind: "command", environmentId: hostId, projectId },
    });
    expect(resolveVerifierDraft({ ...command, targetKey: targetOptions[1]!.key }).ok).toBe(false);
    expect(resolveVerifierDraft({ ...command, targetKey: "missing" }).ok).toBe(false);
  });
});

describe("saving a check", () => {
  const submitted = { ...checkDraft(), expanded: true, text: "Verify the release" };
  it("keeps verifier fields and text after a failed save", async () => {
    let current = submitted;
    await expect(
      saveCheckDraft(
        submitted,
        async () => {
          throw new Error("offline");
        },
        (update) => {
          current = update(current);
        },
      ),
    ).rejects.toThrow("offline");
    expect(current).toBe(submitted);
  });

  it("resets a saved draft without clearing edits made while saving", async () => {
    let current = submitted;
    const update = (apply: (draft: typeof submitted) => typeof submitted) => {
      current = apply(current);
    };
    const pending = saveCheckDraft(submitted, async () => {}, update);
    current = { ...submitted, text: "Another check" };
    await pending;
    expect(current.text).toBe("Another check");
    await saveCheckDraft(current, async () => {}, update);
    expect(current).toEqual(checkDraft());
  });
});
