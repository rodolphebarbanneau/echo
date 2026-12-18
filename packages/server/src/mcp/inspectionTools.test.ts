import { describe, expect, it, vi } from "vite-plus/test";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  WS_METHODS,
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
import { dropReply, RpcFailure, startMockT3Server } from "../fleet/loopbackT3.fixture.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import { InspectionError, type InspectionPage } from "../inspection/types.ts";
import { toolAnnotationsFor } from "./toolCatalog.ts";
import { isToolAllowedForScope, clarificationTool } from "./toolAccess.ts";

const environmentId = "env_master" as EnvironmentId;
const projectId = "p1" as ProjectId;
const ids = { environmentId, projectId };
const admin = {
  subject: "admin",
  sessionId: "session",
  scopes: [
    AuthAccessWriteScope,
    AuthFilesystemReadScope,
    AuthOrchestrationOperateScope,
    AuthOrchestrationReadScope,
  ],
};
const guest = { subject: "guest", sessionId: "viewer", scopes: [AuthOrchestrationReadScope] };
const phone = {
  subject: "phone",
  sessionId: "mobile",
  scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
};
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
  it("distinguishes a Windows Git index lock from an interrupted socket and a rejected ticket", async () => {
    const h = await setup();
    const root = "C:\\work\\private-checkout";
    let ticketStatus = 200;
    let drop = false;
    let corrupt = false;
    let missing = false;
    const { baseUrl } = await startMockT3Server(
      (request, response) => {
        if (request.url === "/api/auth/websocket-ticket") {
          response.statusCode = ticketStatus;
          response.end(JSON.stringify({ ticket: "secret-ticket" }));
          return;
        }
        expect(request.url).toBe("/api/orchestration/shell");
        response.end(
          JSON.stringify({
            projects: missing
              ? []
              : [
                  {
                    id: projectId,
                    title: "Windows",
                    workspaceRoot: root,
                    scripts: [],
                    defaultModelSelection: null,
                    createdAt: "2026-01-01T00:00:00Z",
                    updatedAt: "2026-01-01T00:00:00Z",
                  },
                ],
          }),
        );
      },
      (tag, payload) => {
        expect(tag).toBe(WS_METHODS.subscribeVcsStatus);
        expect(payload).toEqual({ cwd: root, includeRemote: false, omitWorkingTreeFiles: true });
        if (corrupt)
          return new RpcFailure({
            _tag: "GitCommandError",
            operation: "GitVcsDriver.statusDetails.status",
            detail: "Git index unreadable.",
            exitCode: 128,
            command: "secret-command",
            cwd: root,
          });
        return drop
          ? dropReply
          : new RpcFailure({
              _tag: "GitCommandError",
              operation: "GitVcsDriver.statusDetails.indexPath",
              detail: "Git index is locked. Status will resume when the index lock is removed.",
              command: "secret-command",
              cwd: root,
            });
      },
    );
    const gateway = new T3GatewayLive(
      { ...h.engine.host, masterLoopbackUrl: baseUrl },
      h.engine.store,
    );
    Object.assign(h.engine.gateway, { openInspection: gateway.openInspection.bind(gateway) });
    const inventory = () => h.call("echo_list_repositories", ids);
    expect(await h.call("echo_list_projects", ids)).toMatchObject({
      items: [{ status: "available" }],
    });
    const locked = await inventory();
    expect(locked).toMatchObject({
      status: "unverifiable",
      diagnostic: "git_index_locked",
      items: [{ role: "root", status: "unverifiable", diagnostic: "git_index_locked" }],
    });
    expect(JSON.stringify(locked)).not.toMatch(/secret|private-checkout|127\.0\.0\.1|connection/);
    const report = () => h.engine.handleRpc(guest, methods.recentInspectionFailure, {});
    expect(await report()).toEqual({
      operation: "repositories",
      diagnostic: "git_index_locked",
      durationMs: expect.any(Number),
      checkedAt: expect.any(String),
    });
    const other = await setup();
    expect(await other.engine.handleRpc(guest, methods.recentInspectionFailure, {})).toBeNull();
    await expect(
      h.engine.handleRpc({ ...guest, scopes: [] }, methods.recentInspectionFailure, {}),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    corrupt = true;
    const broken = await inventory();
    expect(broken).toMatchObject({
      status: "unverifiable",
      diagnostic: "git_index_unreadable",
      items: [{ role: "root", status: "unverifiable", diagnostic: "git_index_unreadable" }],
    });
    expect(JSON.stringify(broken)).not.toMatch(/secret|private-checkout|127\.0\.0\.1/);
    expect(await report()).toMatchObject({ diagnostic: "git_index_unreadable" });
    corrupt = false;
    drop = true;
    expect(await inventory()).toMatchObject({ status: "unverifiable", diagnostic: "transport" });
    expect(await report()).toMatchObject({ diagnostic: "transport" });
    ticketStatus = 403;
    expect(await inventory()).toMatchObject({
      status: "inaccessible",
      diagnostic: "access_denied",
      items: [],
    });
    missing = true;
    expect(await inventory()).toMatchObject({
      status: "absent",
      diagnostic: "project_missing",
      items: [],
    });
    expect(h.executed).toEqual([]);
  });

  it("drops all repository rows when access is denied or the Project is relinked during a failed read", async () => {
    const h = await setup();
    const open = h.engine.gateway.openInspection!;
    let mode: "failure" | "denied" | "relink" = "failure";
    vi.spyOn(h.engine.gateway, "openInspection").mockImplementation(async (...args) => {
      const source = await open(...args);
      return {
        ...source,
        project: { ...source.project, trackedFolders: [{ path: "/tracked" }] },
        rpc: async <T>(_method: string, payload: unknown) => {
          if ((payload as { cwd: string }).cwd === "/tracked") {
            if (mode === "denied")
              throw new Error("secret", {
                cause: [{ error: { _tag: "EnvironmentAuthorizationError" } }],
              });
            if (mode === "relink") {
              h.engine.store.removeSpaceProject("test", h.spaceId, environmentId, projectId);
              h.link(projectId);
            }
            throw new Error("secret");
          }
          return {
            _tag: "snapshot",
            local: {
              isRepo: true,
              hasPrimaryRemote: false,
              isDefaultRef: true,
              refName: "main",
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
            },
            remote: null,
          } as T;
        },
      };
    });
    const inventory = () => h.call("echo_list_repositories", ids);
    const partial = await inventory();
    expect(partial).toMatchObject({
      status: "available",
      partial: true,
      items: [
        { role: "root", branch: "main" },
        { role: "tracked_folder", status: "unverifiable" },
      ],
    });
    expect(JSON.stringify(partial)).not.toContain("secret");
    const report = () => h.engine.handleRpc(guest, methods.recentInspectionFailure, {});
    expect(await report()).toMatchObject({ operation: "tracked_folder" });
    const first = (await h.call("echo_list_repositories", { ...ids, limit: 1 })) as InspectionPage;
    expect(first.nextCursor).toBeTruthy();
    const continuation = await h.call("echo_list_repositories", {
      ...ids,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(continuation).toMatchObject({ status: "unverifiable" });
    expect(await report()).toMatchObject({ operation: "tracked_folder" });
    for (mode of ["denied", "relink"] as const) {
      const discarded = await inventory();
      expect(discarded).toMatchObject({
        status: "inaccessible",
        diagnostic: "access_denied",
        items: [],
      });
      expect(JSON.stringify(discarded)).not.toMatch(/main|secret|tracked/);
    }
  });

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
          orchestrator: {
            writeFiles: false,
            files: { status: "available", wholeProject: true },
          },
        },
      ],
    });
    expect(await h.inspect()).toMatchObject({
      source: "default",
      policy: { wholeProject: true, locations: [] },
      user: { canManage: true, canReadFiles: true },
      orchestrator: { status: "available" },
    });
    expect(await h.inspect(guest)).toMatchObject({
      policy: off,
      revision: null,
      approvedRoot: null,
      user: { canManage: false, canReadFiles: false },
    });
    expect((await h.inspect(guest)).source).toBeUndefined();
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

  it("binds an unpinned linked Project to its identity on first read", async () => {
    const h = await setup();
    const { revision } = await h.inspect();
    expect((await h.read("README.md")).status).toBe("available");
    expect(await h.inspect()).toMatchObject({
      source: "default",
      approvedRoot: "/work/demo",
      revision,
    });
    h.recreate();
    expect((await h.read("README.md")).status).toBe("inaccessible");
    expect(h.reads()).toBe(1);
    await h.save(off, revision);
    expect(await h.inspect()).toMatchObject({ source: "explicit", policy: off });
  });

  it("discards a pending folder lookup if the Project is unlinked and linked again", async () => {
    const h = await setup();
    const open = h.engine.gateway.openInspection!;
    const openInspection = vi.fn(open).mockImplementationOnce(async (...args) => {
      const source = await open(...args);
      h.engine.store.removeSpaceProject("test", h.spaceId, environmentId, projectId);
      h.move("/replacement");
      h.link(projectId);
      return source;
    });
    Object.assign(h.engine.gateway, { openInspection });

    expect(await h.read("README.md")).toMatchObject({ status: "inaccessible", items: [] });
    expect(h.reads()).toBe(0);
    expect((await h.inspect()).approvedRoot).toBeNull();
    expect((await h.read("README.md")).status).toBe("available");
    expect((await h.inspect()).approvedRoot).toBe("/replacement");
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

  it("allows default read-only reads on authorized machines while enforcing restrictions, opt-out and caller scopes", async () => {
    const h = await setup();
    expect(await h.read("README.md")).toMatchObject({
      status: "available",
      items: [{ relativePath: "README.md", untrusted: true, contents: "safe" }],
    });
    const initialReads = h.reads();
    for (const path of [".git/config", "docs/.env", "../private", "secret.key", "/etc/passwd"]) {
      expect((await h.read(path)).status).toBe("inaccessible");
    }
    expect(h.reads()).toBe(initialReads);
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
    expect(await h.inspect()).toMatchObject({ source: "explicit", policy: selected });
    expect(await h.inspect(guest)).toMatchObject({ policy: off, revision: null });
    const afterRestrict = h.reads();
    for (const path of ["README.md/child", "docs-v2/a", "docs/../private", "docs/.env", "secret"]) {
      expect((await h.read(path)).status).toBe("inaccessible");
    }
    expect(h.reads()).toBe(afterRestrict);
    expect((await h.read("README.md")).status).toBe("available");
    expect((await h.read("docs/a/b.md")).status).toBe("available");
    expect((await h.read("docs/gone")).status).toBe("absent");
    await expect(h.save(off)).rejects.toMatchObject({ code: "conflict" });
    const { revision } = await h.inspect();
    await h.save({ wholeProject: true, locations: [] }, revision);
    expect((await h.read("other")).status).toBe("available");
    expect((await h.read(".git/config")).status).toBe("inaccessible");
    await h.save(off, (await h.inspect()).revision);
    expect(await h.inspect()).toMatchObject({
      source: "explicit",
      approvedRoot: null,
      policy: off,
      orchestrator: { status: "inaccessible" },
    });
    await expect(h.save(selected)).rejects.toMatchObject({ code: "conflict" });
    expect((await h.read("README.md")).status).toBe("inaccessible");
    // Re-calling spacesLinkProject on an already-linked Project never overrides an explicit opt-out.
    await h.engine.handleRpc(admin, methods.spacesLinkProject, { spaceId: h.spaceId, ...ids });
    expect((await h.read("README.md")).status).toBe("inaccessible");
  });

  it("requires environment filesystem:read on remote workers and stops reads on revocation", async () => {
    const h = await setup();
    const workerEnv = "env_worker" as EnvironmentId;
    const workerProject = "wp1" as ProjectId;
    h.engine.store.fleet.saveEnvironment("test", {
      environmentId: workerEnv,
      name: "Build box",
      role: "worker",
      endpointUrl: "http://127.0.0.1:4100",
      sessionSecretRef: "worker:secret",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      status: "connected",
      t3Version: "0.1.16",
      capabilities: ["threads", "projects"],
      versionWarning: null,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    });
    await h.engine.handleRpc(admin, methods.spacesLinkProject, {
      spaceId: h.spaceId,
      environmentId: workerEnv,
      projectId: workerProject,
    });
    const workerTarget = { spaceId: h.spaceId, environmentId: workerEnv, projectId: workerProject };
    const readWorker = (relativePath: string) =>
      h.call("echo_read_file", {
        environmentId: workerEnv,
        projectId: workerProject,
        relativePath,
      });
    // Unauthorized worker: linked project stays inaccessible with zero file reads.
    expect(await readWorker("README.md")).toMatchObject({ status: "inaccessible", items: [] });
    expect(h.reads()).toBe(0);
    // Grant filesystem:read on the worker -> linked project is readable by default (pinned to link root).
    const existingEnv = h.engine.store.fleet.getEnvironment(workerEnv)!;
    h.engine.store.fleet.saveEnvironment("test", {
      ...existingEnv,
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthFilesystemReadScope],
    });
    expect(await readWorker("README.md")).toMatchObject({ status: "available" });
    // Explicit opt-out on this Space blocks reads even on an authorized worker.
    const inspected = (await h.engine.handleRpc(
      admin,
      methods.spacesInspectAccess,
      workerTarget,
    )) as ProjectAccess;
    expect(inspected).toMatchObject({ source: "default", approvedRoot: "/work/demo" });
    await h.engine.handleRpc(admin, methods.spacesSetFileAccess, {
      ...workerTarget,
      expectedRevision: inspected.revision,
      workspaceRoot: null,
      projectCreatedAt: null,
      policy: off,
    });
    expect((await readWorker("README.md")).status).toBe("inaccessible");
    // Re-enable then revoke machine filesystem:read -> reads immediately fail.
    const optedOut = (await h.engine.handleRpc(
      admin,
      methods.spacesInspectAccess,
      workerTarget,
    )) as ProjectAccess;
    await h.engine.handleRpc(admin, methods.spacesSetFileAccess, {
      ...workerTarget,
      expectedRevision: optedOut.revision,
      workspaceRoot: optedOut.workspaceRoot,
      projectCreatedAt: optedOut.projectCreatedAt,
      policy: { wholeProject: true, locations: [] },
    });
    expect((await readWorker("README.md")).status).toBe("available");
    h.engine.store.fleet.saveEnvironment("test", {
      ...existingEnv,
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    expect((await readWorker("README.md")).status).toBe("inaccessible");
  });

  it("pins admin-linked default access against moved or recreated roots and denies privilege escalation by restricted devices", async () => {
    const h = await setup();
    const pinnedProject = "pinned" as ProjectId;
    const pinnedTarget = { spaceId: h.spaceId, environmentId, projectId: pinnedProject };
    await h.engine.handleRpc(admin, methods.spacesLinkProject, pinnedTarget);
    expect(
      (await h.engine.handleRpc(admin, methods.spacesInspectAccess, pinnedTarget)) as ProjectAccess,
    ).toMatchObject({
      source: "default",
      approvedRoot: "/work/demo",
      orchestrator: { status: "available" },
    });
    expect(
      (
        await h.call("echo_read_file", {
          environmentId,
          projectId: pinnedProject,
          relativePath: "README.md",
        })
      ).status,
    ).toBe("available");
    h.move("/moved");
    expect(
      (
        await h.call("echo_read_file", {
          environmentId,
          projectId: pinnedProject,
          relativePath: "README.md",
        })
      ).status,
    ).toBe("inaccessible");
    h.move("/work/demo");
    h.recreate();
    expect(
      (
        await h.call("echo_read_file", {
          environmentId,
          projectId: pinnedProject,
          relativePath: "README.md",
        })
      ).status,
    ).toBe("inaccessible");

    // Restricted device without access:write or filesystem:read cannot grant reads by linking
    // or bypass an admin opt-out via unlink + relink.
    const restrictedProject = "restricted" as ProjectId;
    await h.engine.handleRpc(phone, methods.spacesLinkProject, {
      spaceId: h.spaceId,
      environmentId,
      projectId: restrictedProject,
    });
    expect(
      (
        await h.call("echo_read_file", {
          environmentId,
          projectId: restrictedProject,
          relativePath: "README.md",
        })
      ).status,
    ).toBe("inaccessible");

    await h.save(off);
    expect((await h.read("README.md")).status).toBe("inaccessible");
    await h.engine.handleRpc(phone, methods.spacesUnlinkProject, { spaceId: h.spaceId, ...ids });
    await h.engine.handleRpc(phone, methods.spacesLinkProject, { spaceId: h.spaceId, ...ids });
    expect((await h.read("README.md")).status).toBe("inaccessible");
  });

  it("blocks provider login files before dispatching a default read to a worker", async () => {
    const h = await setup();
    for (const root of [
      "C:\\example\\.codex\\",
      "C:\\example\\.codex\\skills\\..",
      "/work/.codex/.",
    ]) {
      h.move(root);
      await expect(
        h.save({ wholeProject: false, locations: [{ kind: "file", path: "auth.json" }] }),
      ).rejects.toMatchObject({ code: "invalid_input" });
      expect((await h.read("AUTH.json")).status).toBe("inaccessible");
    }
    expect(h.reads()).toBe(0);
    expect((await h.read("AGENTS.md")).status).toBe("available");
  });

  it("keeps safe entries in older allowlists that include a protected login file", async () => {
    const h = await setup();
    const { workspaceRoot, projectCreatedAt, revision } = await h.inspect();
    h.engine.store.setFileAccess(
      "fixture",
      h.spaceId,
      environmentId,
      projectId,
      revision,
      workspaceRoot,
      projectCreatedAt,
      {
        wholeProject: false,
        locations: [
          { kind: "file", path: ".codex/auth.json" },
          { kind: "file", path: "README.md" },
        ],
      },
    );
    expect((await h.inspect()).policy.locations).toEqual([{ kind: "file", path: "README.md" }]);
    expect((await h.read(".codex/auth.json")).status).toBe("inaccessible");
    expect((await h.read("other.md")).status).toBe("inaccessible");
    expect((await h.read("README.md")).status).toBe("available");
    expect(h.reads()).toBe(1);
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

  it("requires review when a Project linked inside a protected folder moves", async () => {
    const h = await setup();
    const target = { spaceId: h.spaceId, environmentId, projectId: "protected" };
    h.move("/work/.git/subfolder");
    await h.engine.handleRpc(admin, methods.spacesLinkProject, target);
    h.move("/work/other");
    expect(await h.engine.handleRpc(admin, methods.spacesInspectAccess, target)).toMatchObject({
      approvedRoot: "/work/.git/subfolder",
      workspaceRoot: "/work/other",
      orchestrator: { status: "inaccessible" },
    });
    expect(
      await h.call("echo_read_file", {
        environmentId,
        projectId: target.projectId,
        relativePath: "notes.txt",
      }),
    ).toMatchObject({ status: "inaccessible" });
    expect(h.reads()).toBe(0);
  });

  it("isolates Space policies and prevents transfer across moved roots or stale relink revisions", async () => {
    const h = await setup();
    await h.save(selected);
    const other = h.engine.store.createSpace({ actor: "test", name: "Other", color: "#123" });
    h.engine.store.addSpaceProject("test", other.id, environmentId, projectId);
    const otherTarget = { spaceId: other.id, ...ids };
    const otherInitial = (await h.engine.handleRpc(
      admin,
      methods.spacesInspectAccess,
      otherTarget,
    )) as ProjectAccess;
    await h.engine.handleRpc(admin, methods.spacesSetFileAccess, {
      ...otherTarget,
      expectedRevision: otherInitial.revision,
      workspaceRoot: null,
      projectCreatedAt: null,
      policy: off,
    });
    const otherBinding = await h.engine.orchestratorThreads.ensureOrchestratorWorkspace(other.id);
    // Space A's explicit grant never overrides Space B's explicit opt-out, and Space B's opt-out never blocks Space A.
    expect(
      await h.engine.mcpServer.callTool(otherBinding, "echo_read_file", {
        ...ids,
        relativePath: "README.md",
      }),
    ).toMatchObject({ status: "inaccessible" });
    expect((await h.read("README.md")).status).toBe("available");
    h.move();
    expect((await h.read("README.md")).status).toBe("inaccessible");
    h.engine.store.removeSpaceProject("test", h.spaceId, environmentId, projectId);
    h.link(projectId);
    expect(await h.inspect()).toMatchObject({
      source: "default",
      policy: { wholeProject: true, locations: [] },
    });
    await expect(h.save(selected)).rejects.toMatchObject({ code: "conflict" });
  });

  it("redacts before paging, invalidates a changed file and drops late data on revocation or opt-out", async () => {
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
    const { revision } = await h.inspect();
    h.readHook(() => {
      h.engine.store.setFileAccess(
        "test",
        h.spaceId,
        environmentId,
        projectId,
        revision,
        null,
        null,
        off,
      );
    });
    expect(await h.read("README.md")).toMatchObject({ status: "inaccessible", items: [] });
    await h.save({ wholeProject: true, locations: [] }, (await h.inspect()).revision);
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

  it("resolves Windows repository associations across project and repository tools while preserving access and grant boundaries", async () => {
    const winEnv = "env_win" as EnvironmentId;
    const winProject = "p_win" as ProjectId;
    const forwardRoot = "C:/GitHub/synthetic/demo repo";
    const backwardRoot = "C:\\GitHub\\synthetic\\demo repo";
    const winIdentity = {
      displayName: "echo-synthetic/demo",
      canonicalKey: "github.com/echo-synthetic/demo",
      provider: "github",
      owner: "echo-synthetic",
      name: "demo",
      rootPath: forwardRoot,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://user:secret@github.com/echo-synthetic/demo.git",
      },
    };

    let currentRoot = backwardRoot;
    let cold = false;
    let hasPrimaryRemote = true;
    let revokeMidRead = false;
    let opens = 0;
    let rpcCalls = 0;
    let fileReads = 0;

    const { engine } = createMcpHarness(undefined, async () => {
      opens++;
      let called = false;
      return {
        project: {
          name: "Windows demo",
          workspaceRoot: currentRoot,
          repositoryIdentity: cold ? null : winIdentity,
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        checkFileSupport: async () => {},
        ensureCurrent: () => {
          if (revokeMidRead && called) {
            throw InspectionError.fromStatus("inaccessible", "revoked");
          }
        },
        readThread: async () => null,
        rpc: async <T>(method: string, payload: unknown) => {
          called = true;
          rpcCalls++;
          expect(method).toBe(WS_METHODS.subscribeVcsStatus);
          expect(payload).toEqual({
            cwd: currentRoot,
            includeRemote: false,
            omitWorkingTreeFiles: true,
          });
          return {
            _tag: "snapshot",
            local: {
              isRepo: true,
              hasPrimaryRemote,
              isDefaultRef: true,
              refName: "main",
              hasWorkingTreeChanges: false,
              workingTree: {
                rootPath: backwardRoot,
                files: [],
                insertions: 0,
                deletions: 0,
              },
            },
            remote: null,
          } as T;
        },
        readFile: async () => {
          fileReads++;
          return "safe";
        },
      };
    });
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Win Space", color: "#333" });
    const baseEnv = {
      environmentId: winEnv,
      name: "remote-win",
      role: "worker" as const,
      endpointUrl: "http://127.0.0.1:4101",
      sessionSecretRef: "worker:win-secret",
      scopes: [AuthOrchestrationReadScope, AuthFilesystemReadScope],
      status: "connected" as const,
      t3Version: "0.1.16",
      capabilities: ["threads", "projects"],
      versionWarning: null,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    };
    engine.store.fleet.saveEnvironment("test", baseEnv);
    engine.store.addSpaceProject("test", space.id, winEnv, winProject);
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const targetArgs = { environmentId: winEnv, projectId: winProject };
    const call = (tool: string, args: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, tool, args) as Promise<InspectionPage>;

    for (const workspaceRoot of [backwardRoot, `${backwardRoot}\\packages\\client`]) {
      currentRoot = workspaceRoot;
      cold = false;
      hasPrimaryRemote = true;
      revokeMidRead = false;
      engine.store.fleet.saveEnvironment("test", baseEnv);
      if (!engine.store.hasSpaceProject(space.id, winEnv, winProject)) {
        engine.store.addSpaceProject("test", space.id, winEnv, winProject);
      }

      // 1. Project and repository inspection both surface the GitHub association with raw paths.
      opens = 0;
      rpcCalls = 0;
      const projects = await call("echo_list_projects", targetArgs);
      const repos = await call("echo_list_repositories", targetArgs);
      expect(projects.items).toMatchObject([
        {
          workspaceRoot,
          status: "available",
          repository: {
            status: "available",
            source: "project_shell",
            repository: "echo-synthetic/demo",
            canonicalKey: "github.com/echo-synthetic/demo",
            provider: "github",
          },
        },
      ]);
      expect(repos.status).toBe("available");
      expect(repos.items).toMatchObject([
        {
          workspaceRoot,
          role: "root",
          status: "available",
          repositoryRoot: backwardRoot,
          association: {
            status: "available",
            source: "project_shell",
            repository: "echo-synthetic/demo",
            canonicalKey: "github.com/echo-synthetic/demo",
            provider: "github",
          },
        },
      ]);
      expect(opens).toBe(2);
      expect(rpcCalls).toBe(1);
      expect(JSON.stringify(repos)).not.toContain("https://");
      expect(JSON.stringify(repos)).not.toContain("secret");

      // 2. Cold identity stays unverifiable when a remote exists, and not_associated without one.
      cold = true;
      expect((await call("echo_list_projects", targetArgs)).items).toMatchObject([
        { repository: { status: "unverifiable" } },
      ]);
      expect((await call("echo_list_repositories", targetArgs)).items).toMatchObject([
        { status: "available", association: { status: "unverifiable" } },
      ]);
      hasPrimaryRemote = false;
      expect((await call("echo_list_repositories", targetArgs)).items).toMatchObject([
        { status: "available", association: { status: "not_associated" } },
      ]);
      cold = false;
      hasPrimaryRemote = true;

      // 3. Revocation mid-read discards late repository data.
      revokeMidRead = true;
      expect(await call("echo_list_repositories", targetArgs)).toMatchObject({
        status: "inaccessible",
        items: [],
      });
      revokeMidRead = false;

      // 4. Missing scope, offline worker and unlinked project stop before opening or querying RPC.
      opens = 0;
      rpcCalls = 0;
      engine.store.fleet.saveEnvironment("test", { ...baseEnv, scopes: [] });
      expect(await call("echo_list_repositories", targetArgs)).toMatchObject({
        status: "inaccessible",
        items: [],
      });
      engine.store.fleet.saveEnvironment("test", { ...baseEnv, status: "retrying" });
      expect(await call("echo_list_repositories", targetArgs)).toMatchObject({
        status: "unverifiable",
        items: [],
      });
      engine.store.fleet.saveEnvironment("test", baseEnv);
      engine.store.removeSpaceProject("test", space.id, winEnv, winProject);
      expect(await call("echo_list_repositories", targetArgs)).toMatchObject({
        status: "not_associated",
        items: [],
      });
      expect(opens).toBe(0);
      expect(rpcCalls).toBe(0);
    }

    // 5. File-access grant pinning still requires exact workspaceRoot equality on Windows.
    currentRoot = backwardRoot;
    engine.store.fleet.saveEnvironment("test", baseEnv);
    engine.store.addSpaceProject("test", space.id, winEnv, winProject);
    expect(
      await call("echo_read_file", { ...targetArgs, relativePath: "README.md" }),
    ).toMatchObject({ status: "available" });
    expect(fileReads).toBe(1);
    currentRoot = forwardRoot;
    expect(
      await call("echo_read_file", { ...targetArgs, relativePath: "README.md" }),
    ).toMatchObject({ status: "inaccessible", items: [] });
    expect(fileReads).toBe(1);
  });
});
