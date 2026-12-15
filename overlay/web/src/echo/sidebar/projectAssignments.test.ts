import { emptyEchoState } from "@echo/client/sync";
import type {
  EnvironmentId,
  FleetEnvironment,
  IsoDateTime,
  ProjectId,
  SpaceId,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { projectKey } from "./internalProjects";
import { assignmentTarget, projectChoices, spaceDraftRows } from "./projectAssignments";

const spaceId = "design" as SpaceId;
const other = "studio" as SpaceId;
const local = "laptop" as EnvironmentId;
const remote = "worker" as EnvironmentId;
const id = "shared" as ProjectId;
const project = { environmentId: local, id, title: "Notes", workspaceRoot: "/notes" };
const env = {
  environmentId: local,
  label: "Laptop",
  connection: { phase: "connected" as const, error: null, traceId: null },
};
const addedAt = "2026-01-01T00:00:00.000Z" as IsoDateTime;

describe("Space project assignment", () => {
  it("keeps a picked folder checked through catalog sync without linking a hidden selection", () => {
    const first = projectKey(local, id);
    const second = projectKey(remote, id);
    const picked = { ...project, environmentId: remote };
    const selected = new Map([
      [first, project],
      [second, picked],
    ]);
    const pending = spaceDraftRows([project], selected, second);
    expect(pending.map(({ key, checked, available }) => [key, checked, available])).toEqual([
      [second, true, false],
      [first, true, true],
    ]);
    const live = { ...picked, title: "Renamed" };
    const synced = spaceDraftRows([project, live], selected, second);
    expect(synced.map((row) => row.project)).toEqual([live, project]);
    expect(synced.every((row) => row.checked && row.available)).toBe(true);
    const removed = spaceDraftRows([live], selected, second);
    expect(removed[1]).toMatchObject({ key: first, checked: true, available: false });
    selected.delete(first);
    expect(spaceDraftRows([live], selected, second)).toEqual([synced[0]]);
  });

  it("only keeps the target while inside its Add project flow", () => {
    const intent = { kind: "add-project", spaceId } as const;
    const entry = {
      view: { addonIcon: null, groups: [{ value: "add-project", label: "", items: [] }] },
    };
    const source = { view: { addonIcon: null, groups: [] } };
    expect(assignmentTarget(intent, [entry])).toBe(spaceId);
    expect(assignmentTarget(intent, [entry, source])).toBe(spaceId);
    expect(assignmentTarget(intent, [])).toBeNull();
    expect(assignmentTarget(intent, [source])).toBeNull();
    expect(assignmentTarget({ kind: "add-project" }, [entry])).toBeNull();
    expect(assignmentTarget({ kind: "new-thread-in" }, [entry])).toBeNull();
  });

  it("distinguishes an enrolled machine from a direct T3 connection", () => {
    const master: FleetEnvironment = {
      environmentId: local,
      role: "master",
      status: "connected",
      name: "Laptop",
      endpointUrl: "http://127.0.0.1",
      sessionSecretRef: "",
      scopes: [],
      t3Version: null,
      capabilities: [],
      versionWarning: null,
      lastSeenAt: null,
    };
    const state = { ...emptyEchoState(), environments: new Map([[local, master]]) };
    const rows = projectChoices(
      state,
      spaceId,
      [project, { ...project, environmentId: remote }],
      [],
      [env, { ...env, environmentId: remote, label: "Worker" }],
    );
    expect(rows.map(({ label, registered }) => [label, registered])).toEqual([
      ["Laptop", true],
      ["Worker", false],
    ]);
  });

  it("checks only the current Space and machine, keeping shared checkouts distinct", () => {
    const state = {
      ...emptyEchoState(),
      members: [
        { spaceId, project: { environmentId: remote, projectId: id }, addedAt },
        { spaceId: other, project: { environmentId: local, projectId: id }, addedAt },
      ],
    };
    const rows = projectChoices(
      state,
      spaceId,
      [project, { ...project, environmentId: remote }],
      [],
      [
        env,
        {
          environmentId: remote,
          label: "Server",
          connection: { ...env.connection, phase: "reconnecting" },
        },
      ],
    );
    expect(
      rows.map(({ label, linked, connection }) => ({ label, linked, phase: connection?.phase })),
    ).toEqual([
      { label: "Laptop", linked: false, phase: "connected" },
      { label: "Server", linked: true, phase: "reconnecting" },
    ]);
    expect(rows[0]?.key).not.toBe(rows[1]?.key);
  });

  it("accepts ordinary folders and excludes archived, internal and scratch workspaces", () => {
    const rows = projectChoices(
      emptyEchoState(),
      spaceId,
      [
        project,
        { ...project, id: "archive" as ProjectId, archivedAt: addedAt },
        { ...project, id: "echo_internal_root" as ProjectId },
        { ...project, id: "scratch" as ProjectId, isScratch: true },
        { ...project, id: "alias" as ProjectId, workspaceRoot: "/scratch/" },
      ],
      [],
      [{ ...env, serverConfig: { scratchWorkspaceRoot: "/scratch" } }],
    );
    expect(rows.map((row) => row.project)).toEqual([project]);
  });
});
