import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ProjectId, RunId, ThreadId, WidgetSlug } from "@echo/contracts";
import type { PublicGitHubResult } from "../inspection/publicGitHub.ts";
import { createMcpHarness } from "./mcp.fixture.ts";
import { jsonUtf8ByteLength, MAX_MCP_RESULT_BYTES } from "./mcpResponseBudget.ts";
import { clarificationTool, isToolAllowedForScope } from "./toolAccess.ts";
import { READ_ONLY_ECHO_MCP_TOOLS, toolAnnotationsFor } from "./toolCatalog.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

describe("echo_read_public_github MCP integration", () => {
  it("exposes echo_read_public_github in Space scope only, read-only, never in Root, Widget, or side-chat", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        full_name: "acme/public-b",
        private: false,
        visibility: "public",
        default_branch: "main",
      }),
    );
    const { engine } = createMcpHarness(undefined, undefined, { fetch: fetchMock });
    await engine.start();

    expect(READ_ONLY_ECHO_MCP_TOOLS.has("echo_read_public_github")).toBe(true);
    expect(toolAnnotationsFor("echo_read_public_github")).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(isToolAllowedForScope("space", "echo_read_public_github")).toBe(true);
    expect(isToolAllowedForScope("root", "echo_read_public_github")).toBe(false);
    expect(isToolAllowedForScope("widget", "echo_read_public_github")).toBe(false);
    expect(clarificationTool("echo_read_public_github")).toBe(false);

    const space = engine.store.createSpace({ actor: "test", name: "Audit", color: "#123456" });
    const rootBinding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(null);
    const spaceBinding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const widgetBinding = await engine.orchestratorThreads.ensureWidgetBuilderWorkspace(
      "pub-gh-widget" as WidgetSlug,
    );

    const sideChatLease = engine.orchestratorThreads.issueProviderSession(spaceBinding, {
      threadId: "thr_side" as ThreadId,
      providerInstanceId: "test",
      providerSessionId: "sess_side",
      clarification: true,
      activeRun: async () => "run_side" as RunId,
    });
    const sideChatBinding = engine.orchestratorThreads.resolveMcpToken(sideChatLease.token)!;

    await expect(
      engine.mcpServer.callTool(rootBinding, "echo_read_public_github", {
        owner: "acme",
        repo: "public-b",
        resource: "repository",
      }),
    ).rejects.toThrow(/Scope violation/);

    await expect(
      engine.mcpServer.callTool(widgetBinding, "echo_read_public_github", {
        owner: "acme",
        repo: "public-b",
        resource: "repository",
      }),
    ).rejects.toThrow(/Scope violation/);

    await expect(
      engine.mcpServer.callTool(sideChatBinding, "echo_read_public_github", {
        owner: "acme",
        repo: "public-b",
        resource: "repository",
      }),
    ).rejects.toThrow(/explain work only/);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads public repo B without linked projects, credentials, worker launch, or working Git on linked project A", async () => {
    const openInspection = vi.fn(async () => {
      throw new Error("Simulated Windows Git index.lock failure on Project A");
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/repos/upstream/repo-b")) {
        return jsonResponse({
          full_name: "upstream/repo-b",
          private: false,
          visibility: "public",
          default_branch: "main",
          description: "Public target B",
        });
      }
      if (url.endsWith("/repos/upstream/repo-b/releases/latest")) {
        return jsonResponse({
          id: 7,
          tag_name: "v2.4.0",
          name: "v2.4.0",
          draft: false,
          prerelease: false,
          body: "Latest public release notes",
        });
      }
      return jsonResponse({}, 404);
    });

    const { engine, executed } = createMcpHarness(undefined, openInspection, {
      fetch: fetchMock,
    });
    await engine.start();

    // 1. Empty Space (zero projects) can read public repo B directly.
    const emptySpace = engine.store.createSpace({ actor: "test", name: "Empty", color: "#111" });
    const emptyBinding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(
      emptySpace.id,
    );
    const repoResult = (await engine.mcpServer.callTool(emptyBinding, "echo_read_public_github", {
      owner: "upstream",
      repo: "repo-b",
      resource: "repository",
    })) as PublicGitHubResult & { spaceId: string; source: string };

    expect(repoResult.status).toBe("available");
    expect(repoResult.spaceId).toBe(emptySpace.id);
    expect(repoResult.untrusted).toBe(true);
    expect(repoResult.permissions).toMatchObject({
      authenticated: false,
      credentialsUsed: false,
      writeRights: "unverified",
    });
    expect(repoResult.item).toMatchObject({
      fullName: "upstream/repo-b",
      defaultBranch: "main",
    });

    // 2. Space with linked Project A whose Git inspection fails can still read public repo B,
    //    even while automation is paused.
    const spaceWithA = engine.store.createSpace({ actor: "test", name: "With A", color: "#222" });
    engine.store.addSpaceProject(
      "test",
      spaceWithA.id,
      "env_master" as EnvironmentId,
      "proj_a" as ProjectId,
    );
    engine.store.setAutomationPause("test", "Paused by user");
    const bindingA = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceWithA.id);

    const releaseResult = (await engine.mcpServer.callTool(bindingA, "echo_read_public_github", {
      owner: "upstream",
      repo: "repo-b",
      resource: "releases",
      latest: true,
    })) as PublicGitHubResult;

    expect(releaseResult.status).toBe("available");
    expect(releaseResult.item).toMatchObject({ tagName: "v2.4.0" });
    expect(openInspection).not.toHaveBeenCalled();
    expect(executed).toEqual([]);
    expect(engine.store.actions.listActions()).toEqual([]);
    expect(jsonUtf8ByteLength(releaseResult)).toBeLessThanOrEqual(MAX_MCP_RESULT_BYTES);
  });

  it("discards fetched public data if the Space is archived or the provider turn ends mid-request", async () => {
    let activeRun: RunId | null = "run_active" as RunId;
    let onFetch: () => void = () => {};
    const fetchMock = vi.fn(async () => {
      onFetch();
      return jsonResponse({
        number: 1,
        full_name: "acme/echo",
        private: false,
        visibility: "public",
        body: "Must not leak after session invalidation",
      });
    });

    const { engine } = createMcpHarness(undefined, undefined, { fetch: fetchMock });
    await engine.start();

    const space = engine.store.createSpace({ actor: "test", name: "Live", color: "#333" });
    const workspace = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const lease = engine.orchestratorThreads.issueProviderSession(workspace, {
      threadId: "thr_orch" as ThreadId,
      providerInstanceId: "test",
      providerSessionId: "sess_1",
      clarification: false,
      activeRun: async () => activeRun,
    });
    const binding = engine.orchestratorThreads.resolveMcpToken(lease.token)!;

    // Turn ends mid-flight
    onFetch = () => {
      activeRun = null;
    };
    const endedRes = (await engine.mcpServer.callTool(binding, "echo_read_public_github", {
      owner: "acme",
      repo: "echo",
      resource: "issue",
      number: 1,
      includeComments: true,
    })) as PublicGitHubResult;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(endedRes.status).toBe("inaccessible");
    expect(endedRes.error?.category).toBe("session_invalid");
    expect(endedRes.item).toBeUndefined();
    expect(JSON.stringify(endedRes)).not.toContain("Must not leak");

    // Space archived mid-flight
    activeRun = "run_active_2" as RunId;
    onFetch = () => {
      engine.store.updateSpace("test", space.id, { status: "archived" });
    };
    const archivedRes = (await engine.mcpServer.callTool(binding, "echo_read_public_github", {
      owner: "acme",
      repo: "echo",
      resource: "issue",
      number: 1,
      includeComments: true,
    })) as PublicGitHubResult;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(archivedRes.status).toBe("inaccessible");
    expect(archivedRes.error?.category).toBe("session_invalid");
    expect(archivedRes.item).toBeUndefined();
    expect(JSON.stringify(archivedRes)).not.toContain("Must not leak");
  });

  it("handles JSON-RPC tools/call validation errors as isError=true and valid reads with structuredContent", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        full_name: "acme/echo",
        private: false,
        visibility: "public",
        default_branch: "main",
      }),
    );
    const { engine } = createMcpHarness(undefined, undefined, { fetch: fetchMock });
    await engine.start();

    const space = engine.store.createSpace({ actor: "test", name: "RPC", color: "#444" });
    const workspace = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const lease = engine.orchestratorThreads.issueProviderSession(workspace, {
      threadId: "thr_rpc" as ThreadId,
      providerInstanceId: "test",
      providerSessionId: "sess_rpc",
      clarification: false,
      activeRun: async () => "run_rpc" as RunId,
    });

    const bad = await engine.mcpServer.handleRequest({
      bearerToken: lease.token,
      isLoopback: true,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "echo_read_public_github",
          arguments: { owner: "acme", repo: "echo", resource: "file", path: "../secret" },
        },
      },
    });
    expect(bad.status).toBe(200);
    expect(bad.response?.result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining('Invalid "path"') }],
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const ok = await engine.mcpServer.handleRequest({
      bearerToken: lease.token,
      isLoopback: true,
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "echo_read_public_github",
          arguments: { owner: "acme", repo: "echo", resource: "repository" },
        },
      },
    });
    expect(ok.status).toBe(200);
    expect(ok.response?.result).toMatchObject({
      structuredContent: {
        status: "available",
        repository: "acme/echo",
        untrusted: true,
      },
    });
  });
});
