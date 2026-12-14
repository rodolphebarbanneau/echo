import { describe, expect, it } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS as methods,
  type EnvironmentId,
  type ProjectId,
  type ProjectAccess,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import { createMcpHarness } from "./mcp.fixture.ts";
import { InspectionError, type InspectionPage } from "../inspection/types.ts";
import { toolAnnotationsFor } from "./toolCatalog.ts";
import { isToolAllowedForScope, clarificationTool } from "./toolAccess.ts";

const environmentId = "env_master" as EnvironmentId;
const projectId = "p1" as ProjectId;
const ids = { environmentId, projectId };
const admin = {
  subject: "admin",
  sessionId: "session",
  scopes: [AuthAccessWriteScope, AuthFilesystemReadScope, AuthOrchestrationReadScope],
};
const guest = { subject: "guest", sessionId: "viewer", scopes: [AuthOrchestrationReadScope] };
const selected = {
  wholeProject: false,
  locations: [
    { kind: "file", path: "README.md" },
    { kind: "folder", path: "docs" },
  ],
};
const off = { wholeProject: false, locations: [] };

async function setup() {
  let root = "/work/demo",
    contents = "safe",
    reads = 0;
  let onRead: () => void = () => {};
  let createdAt = "2026-01-01T00:00:00.000Z";
  let supported = true;
  const { engine, executed } = createMcpHarness(undefined, async (_space, _env, id) => {
    if (id === "removed") throw InspectionError.fromStatus("absent", "Project deleted.");
    if (id === "outage") throw new Error("api_key=never-expose");
    if (id === "denied")
      throw new Error("WS failed", {
        cause: [{ failure: { _tag: "EnvironmentAuthorizationError" } }],
      });
    return {
      project: { name: "Newsroom", workspaceRoot: root, repositoryIdentity: null },
      createdAt,
      checkFileSupport: async () => {
        if (!supported)
          throw InspectionError.fromStatus("unverifiable", "Verified reader unavailable.");
      },
      ensureCurrent: () => {},
      readThread: async () => null,
      rpc: async () => {
        throw new Error("token=hidden");
      },
      readFile: async (path) => {
        reads++;
        onRead();
        if (path === "docs/gone") throw InspectionError.fromStatus("absent", "File missing.");
        return contents;
      },
    };
  });
  await engine.start();
  const space = engine.store.createSpace({
    actor: "test",
    name: "Public relations",
    color: "#222",
  });
  const spaceId = space.id;
  const target = { spaceId, ...ids };
  const link = (id: string) =>
    engine.store.addSpaceProject("test", spaceId, environmentId, id as ProjectId);
  link(projectId);
  const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
  const call = (tool: string, args: Record<string, unknown>) =>
    engine.mcpServer.callTool(binding, tool, args) as Promise<InspectionPage>;
  const read = (relativePath: string, cursor?: string) =>
    call("echo_read_file", { ...ids, relativePath, ...(cursor && { cursor }) });
  const inspect = (who = admin) =>
    engine.handleRpc(who, methods.spacesInspectAccess, target) as Promise<ProjectAccess>;
  const { revision: initialRevision, projectCreatedAt } = await inspect();
  const save = (policy: unknown, expectedRevision: string | null = initialRevision, who = admin) =>
    engine.handleRpc(who, methods.spacesSetFileAccess, {
      ...target,
      workspaceRoot: root,
      projectCreatedAt,
      policy,
      expectedRevision,
    });
  return {
    spaceId,
    engine,
    executed,
    binding,
    link,
    call,
    read,
    inspect,
    save,
    reads: () => reads,
    recreate: () => {
      createdAt = "2026-02-01T00:00:00.000Z";
    },
    disableReader: () => {
      supported = false;
    },
    readHook: (fn: () => void) => {
      onRead = fn;
    },
    move: (next = "/moved") => {
      root = next;
    },
    write: (text: string) => {
      contents = text;
    },
  };
}

describe("Space inspection", () => {
  it("exposes the six read tools only to the Space coordinator", async () => {
    const h = await setup();
    for (const name of [
      "echo_list_projects",
      "echo_inspect_access",
      "echo_list_scheduled_tasks",
      "echo_list_repositories",
      "echo_list_pull_requests",
      "echo_read_file",
    ] as const) {
      expect(toolAnnotationsFor(name).readOnlyHint).toBe(true);
      expect(isToolAllowedForScope("space", name)).toBe(true);
      expect(isToolAllowedForScope("root", name)).toBe(false);
      expect(isToolAllowedForScope("widget", name)).toBe(false);
      expect(clarificationTool(name)).toBe(false);
    }
    await expect(
      h.call("echo_read_file", { ...ids, relativePath: "docs/a", spaceId: "other" }),
    ).rejects.toThrow();
    expect((await h.call("echo_inspect_access", { ...ids, projectId: "unlinked" })).status).toBe(
      "not_associated",
    );
    expect(await h.call("echo_inspect_access", ids)).toMatchObject({
      items: [
        {
          user: { status: "unverifiable" },
          orchestrator: { writeFiles: false, files: { status: "inaccessible" } },
        },
      ],
    });
    expect(await h.inspect()).toMatchObject({ user: { canManage: true, canReadFiles: true } });
    expect(await h.inspect(guest)).toMatchObject({
      user: { canManage: false, canReadFiles: false },
    });
    expect(h.reads()).toBe(0);
    expect(h.executed).toEqual([]);
  });

  it("pages real associations and distinguishes missing records from failed reads", async () => {
    const h = await setup();
    h.link("removed");
    h.link("outage");
    const page = await h.call("echo_list_projects", { limit: 1 });
    expect(page.items).toMatchObject([
      {
        ...ids,
        role: "member",
        status: "available",
        workspaceRoot: "/work/demo",
        name: "Newsroom",
        repository: { status: "unverifiable" },
      },
    ]);
    expect(page.nextCursor).toBeTruthy();
    const tail = await h.call("echo_list_projects", { cursor: page.nextCursor });
    expect(tail.items).toMatchObject([{ status: "absent" }, { status: "unverifiable" }]);
    expect(JSON.stringify(tail)).not.toContain("never-expose");
    h.link("new");
    expect((await h.call("echo_list_projects", { cursor: page.nextCursor })).status).toBe(
      "unverifiable",
    );
    expect(await h.call("echo_get_context", { sections: ["members"] })).toMatchObject({
      memberInventory: { total: 4, tool: "echo_list_projects" },
    });
  });

  it("distinguishes rejected credentials and unavailable readers without reading a file", async () => {
    const h = await setup();
    h.link("denied");
    expect(await h.call("echo_list_projects", { projectId: "denied" })).toMatchObject({
      items: [{ status: "inaccessible" }],
    });
    h.disableReader();
    expect(await h.inspect()).toMatchObject({ orchestrator: { status: "unverifiable" } });
    await expect(h.save(selected)).rejects.toMatchObject({ code: "unavailable" });
    expect(h.reads()).toBe(0);
  });

  it("pages only effective locations and invalidates grants for a recreated Project", async () => {
    const h = await setup();
    const locations = Array.from({ length: 32 }, (_, i) => ({
      kind: "file",
      path: "資".repeat(480) + i,
    }));
    await h.save({ wholeProject: false, locations });
    const page = await h.call("echo_inspect_access", { ...ids, limit: 20 });
    expect(page.nextCursor).toBeTruthy();
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(20000);
    expect(page.items).toMatchObject([{ orchestrator: { files: { totalLocations: 32 } } }]);
    const exact = await h.call("echo_inspect_access", { ...ids, relativePath: locations[0]!.path });
    expect(exact.items).toMatchObject([{ orchestrator: { files: { status: "available" } } }]);
    expect(JSON.stringify(exact)).not.toContain(locations[1]!.path);
    await h.save(selected, (await h.inspect()).revision);
    expect((await h.call("echo_inspect_access", { ...ids, cursor: page.nextCursor })).status).toBe(
      "unverifiable",
    );
    h.recreate();
    await expect(h.save(selected, (await h.inspect()).revision)).rejects.toMatchObject({
      code: "conflict",
    });
    expect((await h.read("README.md")).status).toBe("inaccessible");
    expect(h.reads()).toBe(0);
  });

  it("grants nothing implicitly, enforces both caller scopes and rejects malformed grants", async () => {
    const h = await setup();
    expect((await h.read("README.md")).status).toBe("inaccessible");
    await expect(h.save(selected, null, guest)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    await expect(
      h.save(selected, null, {
        ...guest,
        scopes: [AuthAccessWriteScope, AuthOrchestrationReadScope],
      }),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    for (const policy of [
      { ...selected, wholeProject: true },
      { wholeProject: true },
      { ...selected, locations: [{ kind: "file", path: "../secret" }] },
      { ...selected, locations: [{ kind: "folder", path: "." }] },
    ])
      await expect(h.save(policy)).rejects.toMatchObject({ code: "invalid_input" });
    await h.save(selected);
    expect(await h.inspect(guest)).toMatchObject({ policy: off, revision: null });
    expect(h.reads()).toBe(0);
    for (const path of ["README.md/child", "docs-v2/a", "docs/../private", "docs/.env", "secret"]) {
      expect((await h.read(path)).status).toBe("inaccessible");
    }
    expect(h.reads()).toBe(0);
    expect((await h.read("README.md")).status).toBe("available");
    expect((await h.read("docs/a/b.md")).status).toBe("available");
    expect((await h.read("docs/gone")).status).toBe("absent");
    await expect(h.save(off)).rejects.toMatchObject({ code: "conflict" });
    const { revision } = await h.inspect();
    await h.save({ wholeProject: true, locations: [] }, revision);
    expect((await h.read("other")).status).toBe("available");
    expect((await h.read(".git/config")).status).toBe("inaccessible");
    await h.save(off, (await h.inspect()).revision);
    await expect(h.save(selected)).rejects.toMatchObject({ code: "conflict" });
    expect((await h.read("README.md")).status).toBe("inaccessible");
  });

  it("does not offer or grant reads inside protected Project roots across machines", async () => {
    const h = await setup();
    for (const root of ["/work/.git/subfolder", "C:\\work\\.ssh\\keys"]) {
      h.move(root);
      expect((await h.inspect()).orchestrator).toMatchObject({ status: "inaccessible" });
      await expect(h.save({ wholeProject: true, locations: [] })).rejects.toMatchObject({
        code: "unavailable",
      });
      expect((await h.read("notes.txt")).status).toBe("inaccessible");
    }
    expect(h.reads()).toBe(0);
  });

  it("does not share grants between Spaces, moved roots, or relinked checkouts", async () => {
    const h = await setup();
    await h.save(selected);
    const other = h.engine.store.createSpace({ actor: "test", name: "Other", color: "#123" });
    h.engine.store.addSpaceProject("test", other.id, environmentId, projectId);
    const otherBinding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(other.id);
    expect(
      await h.engine.mcpServer.callTool(otherBinding, "echo_read_file", {
        ...ids,
        relativePath: "README.md",
      }),
    ).toMatchObject({ status: "inaccessible" });
    h.move();
    expect((await h.read("README.md")).status).toBe("inaccessible");
    h.engine.store.removeSpaceProject("test", h.spaceId, environmentId, projectId);
    h.link(projectId);
    expect((await h.inspect()).policy).toEqual(off);
    await expect(h.save(selected)).rejects.toMatchObject({ code: "conflict" });
  });

  it("redacts before paging, invalidates a changed file and drops late data on revocation", async () => {
    const h = await setup();
    await h.save(selected);
    h.write("👋".repeat(5999) + " token=hidden\n" + "z".repeat(9000));
    const page = await h.read("README.md");
    expect(page.status).toBe("available");
    expect(page.nextCursor).toBeTruthy();
    expect(JSON.stringify(page)).not.toContain("hidden");
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(20000);
    const next = await h.read("README.md", page.nextCursor);
    expect(next.status).toBe("available");
    expect(JSON.stringify(next)).not.toContain("hidden");
    h.write("sensitive");
    expect((await h.read("README.md", page.nextCursor)).status).toBe("unverifiable");
    h.readHook(() =>
      h.engine.store.removeSpaceProject("test", h.spaceId, environmentId, projectId),
    );
    expect(await h.read("README.md")).toMatchObject({ status: "inaccessible", items: [] });
  });

  it("rechecks the active provider turn before returning bytes", async () => {
    const h = await setup();
    await h.save(selected);
    let active: RunId | null = "run1" as RunId;
    const lease = h.engine.orchestratorThreads.issueProviderSession(h.binding, {
      threadId: "assistant" as ThreadId,
      providerInstanceId: "test",
      providerSessionId: "test",
      clarification: false,
      activeRun: async () => active,
    });
    h.readHook(() => {
      active = null;
    });
    const bound = h.engine.orchestratorThreads.resolveMcpToken(lease.token)!;
    expect(
      await h.engine.mcpServer.callTool(bound, "echo_read_file", {
        ...ids,
        relativePath: "README.md",
      }),
    ).toMatchObject({ status: "inaccessible", items: [] });
  });
});
