import type { ProjectAccess } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  accessMode,
  grantUnavailable,
  locationProblem,
  prepareFileAccess,
} from "./projectFileAccess";

const access: ProjectAccess = {
  projectCreatedAt: "2026-01-01T00:00:00.000Z",
  approvedRoot: "/project",
  workspaceRoot: "/project",
  revision: "approved",
  policy: { wholeProject: false, locations: [{ path: "src", kind: "folder" }] },
  user: { canManage: true, canReadFiles: true, canOperate: true },
  machine: { connected: true, canReadFiles: true, canInspect: true, fileReaderAvailable: true },
  orchestrator: { status: "available", reason: "Allowed" },
};

describe("Project file access editor", () => {
  it("recognizes login files relative to the selected Project", () => {
    const workspaceRoot = "/project/.codex";
    expect(locationProblem("auth.json", [], workspaceRoot)).toMatch(/Protected/);
    expect(locationProblem("auth.json", [], "/project/examples")).toBeNull();
    expect(
      prepareFileAccess(
        { ...access, workspaceRoot },
        "locations",
        [{ kind: "file", path: "auth.json" }],
        "",
      ),
    ).toBeNull();
  });

  it("binds grants to the reviewed revision and the current project folder", () => {
    const selection = access.policy.locations;
    expect(accessMode(access.policy)).toBe("locations");
    expect(prepareFileAccess(access, "locations", selection, "")).toBeNull();
    const moved = { ...access, workspaceRoot: "/moved" };
    expect(prepareFileAccess(moved, "locations", selection, "")).toEqual({
      expectedRevision: "approved",
      workspaceRoot: "/moved",
      projectCreatedAt: access.projectCreatedAt,
      policy: access.policy,
    });
    expect(prepareFileAccess(access, "whole", selection, "")).toEqual({
      expectedRevision: "approved",
      workspaceRoot: "/project",
      projectCreatedAt: access.projectCreatedAt,
      policy: { wholeProject: true, locations: [] },
    });
  });

  it("allows reapproval after a project is recreated at the same path", () => {
    const recreated: ProjectAccess = {
      ...access,
      orchestrator: { status: "inaccessible", reason: "Project identity changed" },
    };
    expect(prepareFileAccess(recreated, "locations", access.policy.locations, "")).toEqual({
      expectedRevision: access.revision,
      workspaceRoot: access.workspaceRoot,
      projectCreatedAt: access.projectCreatedAt,
      policy: access.policy,
    });
  });

  it("explains an unsupported file reader and still allows revocation", () => {
    const unsupported: ProjectAccess = {
      ...access,
      machine: { ...access.machine, fileReaderAvailable: false },
      orchestrator: { status: "unverifiable", reason: "This machine needs an Echo worker." },
    };
    expect(grantUnavailable(unsupported)).toBe(unsupported.orchestrator.reason);
    expect(prepareFileAccess(unsupported, "whole", [], "")).toBeNull();
    expect(prepareFileAccess(unsupported, "off", [], "")?.workspaceRoot).toBeNull();
  });

  it("allows administrators to revoke access even when a grant would be unsafe", () => {
    for (const blocked of [
      { ...access, workspaceRoot: null },
      { ...access, machine: { ...access.machine, connected: false } },
      { ...access, machine: { ...access.machine, canInspect: false } },
      { ...access, machine: { ...access.machine, canReadFiles: false } },
      { ...access, user: { ...access.user, canReadFiles: false } },
    ]) {
      expect(grantUnavailable(blocked)).toBeTruthy();
      expect(prepareFileAccess(blocked, "whole", [], "")).toBeNull();
      expect(prepareFileAccess(blocked, "off", access.policy.locations, "")).toEqual({
        expectedRevision: "approved",
        workspaceRoot: null,
        projectCreatedAt: null,
        policy: { wholeProject: false, locations: [] },
      });
    }
    const viewer = { ...access, user: { ...access.user, canManage: false } };
    expect(prepareFileAccess(viewer, "off", [], "")).toBeNull();
    expect(prepareFileAccess(viewer, "whole", [], "")).toBeNull();
  });

  it("keeps literal paths and rejects duplicates, protected locations and unfinished lists", () => {
    const first = {
      ...access,
      approvedRoot: null,
      revision: null,
      policy: { wholeProject: false, locations: [] },
    };
    expect(accessMode(first.policy)).toBe("off");
    expect(prepareFileAccess(first, "off", [], "")).toBeNull();
    const revoked = { ...first, revision: "revoked" };
    expect(prepareFileAccess(revoked, "off", [], "")).toBeNull();
    expect(prepareFileAccess(revoked, "whole", [], "")?.expectedRevision).toBe("revoked");
    expect(prepareFileAccess(first, "locations", [], "")).toBeNull();
    for (const value of ["", "../secrets", "/tmp/file", "src/**", "secrets/.env", "src", "src/"]) {
      expect(locationProblem(value, access.policy.locations)).toBeTruthy();
    }
    const locations = Array.from({ length: 32 }, (_, i) => ({
      kind: "file" as const,
      path: `docs/Page ${i}.md`,
    }));
    expect(locationProblem("another", locations)).toBeTruthy();
    expect(prepareFileAccess(first, "locations", locations, "pending")).toBeNull();
    expect(prepareFileAccess(first, "locations", locations, "")).toEqual({
      expectedRevision: null,
      workspaceRoot: "/project",
      projectCreatedAt: access.projectCreatedAt,
      policy: { wholeProject: false, locations },
    });
  });

  it("supports default linked-project read access, one-click opt-out, narrowing and moved-root reapproval", () => {
    const pinnedDefault: ProjectAccess = {
      ...access,
      source: "default",
      policy: { wholeProject: true, locations: [] },
    };
    expect(accessMode(pinnedDefault.policy)).toBe("whole");
    expect(prepareFileAccess(pinnedDefault, "whole", [], "")).toBeNull();
    expect(prepareFileAccess(pinnedDefault, "off", [], "")).toEqual({
      expectedRevision: "approved",
      workspaceRoot: null,
      projectCreatedAt: null,
      policy: { wholeProject: false, locations: [] },
    });
    expect(
      prepareFileAccess(pinnedDefault, "locations", [{ kind: "file", path: "README.md" }], ""),
    ).toEqual({
      expectedRevision: "approved",
      workspaceRoot: "/project",
      projectCreatedAt: access.projectCreatedAt,
      policy: { wholeProject: false, locations: [{ kind: "file", path: "README.md" }] },
    });

    const unpinnedDefault: ProjectAccess = {
      ...pinnedDefault,
      approvedRoot: null,
      revision: null,
    };
    expect(prepareFileAccess(unpinnedDefault, "whole", [], "")).toBeNull();
    expect(prepareFileAccess(unpinnedDefault, "off", [], "")).toEqual({
      expectedRevision: null,
      workspaceRoot: null,
      projectCreatedAt: null,
      policy: { wholeProject: false, locations: [] },
    });

    const movedDefault: ProjectAccess = {
      ...pinnedDefault,
      workspaceRoot: "/moved",
      orchestrator: { status: "inaccessible", reason: "Project moved" },
    };
    expect(prepareFileAccess(movedDefault, "whole", [], "")).toEqual({
      expectedRevision: "approved",
      workspaceRoot: "/moved",
      projectCreatedAt: access.projectCreatedAt,
      policy: { wholeProject: true, locations: [] },
    });

    // Admins can still opt out even when the machine is offline or lacks filesystem:read.
    const unauthorizedMachine: ProjectAccess = {
      ...pinnedDefault,
      machine: { ...access.machine, canReadFiles: false, fileReaderAvailable: false },
      orchestrator: { status: "inaccessible", reason: "Enable Read project files" },
    };
    expect(prepareFileAccess(unauthorizedMachine, "off", [], "")).toEqual({
      expectedRevision: "approved",
      workspaceRoot: null,
      projectCreatedAt: null,
      policy: { wholeProject: false, locations: [] },
    });
    expect(
      prepareFileAccess(
        unauthorizedMachine,
        "locations",
        [{ kind: "file", path: "README.md" }],
        "",
      ),
    ).toBeNull();

    const viewer = { ...pinnedDefault, user: { ...access.user, canManage: false } };
    expect(prepareFileAccess(viewer, "off", [], "")).toBeNull();
  });
});
