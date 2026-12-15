import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Path from "node:path";
import { fixtureReviewProject, type launchFixture } from "../../scripts/offline/provider.ts";
import type { ProjectAccess } from "../../packages/contracts/src/fileAccess.ts";

interface Page {
  readonly status: string;
  readonly reason?: string;
  readonly items: readonly Record<string, unknown>[];
}

export async function verifySpaceInspection(
  fixture: ReturnType<typeof launchFixture>,
  base: string,
  spaceId: string,
  authorization: string,
  rpc: <T>(method: string, payload: Record<string, unknown>) => Promise<T>,
) {
  async function inspect(name: string, args: object) {
    const response = await fetch(base + "/api/echo/mcp", {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    assert.equal(response.status, 200, name);
    const data = (await response.json()) as { result: { structuredContent: Page } };
    assert(data.result?.structuredContent, name + " returned no inspection result");
    return data.result.structuredContent;
  }
  const project = await fixtureReviewProject(fixture.child);
  const target = { spaceId, ...project };
  await rpc("echo.spaces.addMember", { ...target, mutationId: "audit-link" });
  const inventory = await inspect("echo_list_projects", project);
  assert.equal(inventory.status, "available", inventory.reason);
  const row = inventory.items[0];
  assert.equal(row?.status, "available", String(row?.reason));
  assert.equal(row?.name, "Offline review");
  const root = row?.workspaceRoot;
  assert(typeof root === "string" && Path.dirname(root) === Path.resolve(fixture.home));
  const relativePath = "README.md";
  const file = { ...project, relativePath };
  const text = "A public description.\n";
  Fs.writeFileSync(Path.join(root, relativePath), text, { flag: "wx" });
  // Linked Projects allow read-only reads on authorized machines by default, excluding protected paths.
  const defaultRead = await inspect("echo_read_file", file);
  assert.equal(defaultRead.status, "available", defaultRead.reason);
  assert.equal(defaultRead.items[0]?.contents, text);
  assert.equal(
    (await inspect("echo_read_file", { ...project, relativePath: ".git/config" })).status,
    "inaccessible",
  );
  const access = () => rpc<ProjectAccess>("echo.spaces.inspectAccess", target);
  const before = await access();
  assert.equal(before.workspaceRoot, root);
  assert.equal(before.approvedRoot, root);
  assert.equal(before.source, "default");
  assert.equal(before.user.canManage, true);
  assert.equal(before.orchestrator.status, "available");
  await rpc("echo.spaces.setFileAccess", {
    ...target,
    mutationId: "audit-approve",
    expectedRevision: before.revision,
    projectCreatedAt: before.projectCreatedAt,
    workspaceRoot: root,
    policy: { wholeProject: false, locations: [{ kind: "file", path: relativePath }] },
  });
  const granted = await access();
  assert(granted.revision);
  assert.equal(granted.source, "explicit");
  const rights = await inspect("echo_inspect_access", file);
  assert.equal(rights.status, "available", rights.reason);
  assert(granted.machine.fileReaderAvailable && granted.orchestrator.status === "available");
  const read = await inspect("echo_read_file", file);
  assert.equal(read.status, "available", read.reason);
  assert.equal(read.items[0]?.contents, text);
  assert.equal(
    (await inspect("echo_read_file", { ...project, relativePath: "other.txt" })).status,
    "inaccessible",
  );
  const tasks = await inspect("echo_list_scheduled_tasks", project);
  assert.equal(tasks.status, "absent", tasks.reason);
  const repositories = await inspect("echo_list_repositories", project);
  assert.equal(repositories.status, "absent", repositories.reason);
  assert.equal(Fs.readFileSync(Path.join(root, relativePath), "utf8"), text);
  assert.deepEqual(await access(), granted);
  await rpc("echo.spaces.setFileAccess", {
    ...target,
    mutationId: "audit-revoke",
    expectedRevision: granted.revision,
    projectCreatedAt: null,
    workspaceRoot: null,
    policy: { wholeProject: false, locations: [] },
  });
  assert.equal((await inspect("echo_read_file", file)).status, "inaccessible");
  fixture.assertIsolated();
  return target;
}
