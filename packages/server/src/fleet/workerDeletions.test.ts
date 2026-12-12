import type { ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { workerDeletions } from "./workerDeletions.ts";

const endpoint = "http://127.0.0.1:7777";
const ids = ["deleted", "archived", "proxy", "offline"] as ThreadId[];
const projectId = "prj" as ProjectId;
const probe = { afterSequence: 11, offset: 0, projectIds: [projectId], threadIds: ids };

describe("stock worker deletion confirmations", () => {
  it("keeps archives, generic 404s and disconnected threads, and processes only a completed project replay", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).includes("/archived/"))
        return Response.json({ projection: { thread: { archivedAt: "today" } } });
      if (String(url).includes("/proxy/")) return new Response("Not found", { status: 404 });
      if (String(url).includes("/offline/")) throw new Error("offline");
      return Response.json(
        {
          _tag: "EnvironmentResourceNotFoundError",
          code: "not_found",
          reason: "thread_not_found",
        },
        { status: 404 },
      );
    });
    try {
      const result = await workerDeletions(
        { threads: [], projects: [], snapshotSequence: 24 },
        probe,
        endpoint,
        "token",
        async () => [
          { kind: "thread.removed", threadId: ids[1]!, location: "active", sequence: 17 },
          { kind: "project.removed", projectId, sequence: 18 },
          { kind: "synchronized", throughSequence: 24 },
        ],
      );
      expect(result.deletions).toEqual({ projectIds: [projectId], threadIds: ["deleted"] });
      expect(fetch).toHaveBeenCalledTimes(4);
    } finally {
      fetch.mockRestore();
    }
  });

  it("does not mistake a replay gap, incomplete replay or read failure for a deletion", async () => {
    const projects = { ...probe, threadIds: [] };
    const snapshot = { snapshotSequence: 24 };
    const gap = await workerDeletions(snapshot, projects, endpoint, "t", async () => [
      { kind: "snapshot-required" },
    ]);
    const partial = await workerDeletions(snapshot, projects, endpoint, "t", async () => [
      { kind: "project.removed", projectId, sequence: 18 },
    ]);
    const failure = await workerDeletions(snapshot, projects, endpoint, "t", async () => {
      throw new Error("timeout");
    });
    for (const result of [gap, partial, failure]) expect(result.deletions.projectIds).toEqual([]);
    expect(failure.retryReplay).toBe(true);
  });

  it("accepts timestamped tombstones and rejects conflicts or malformed rows", async () => {
    const deletedAt = "2026-03-01T04:05:06.000Z";
    const result = await workerDeletions(
      {
        projects: [
          { id: "removed", deletedAt },
          { id: "hidden", deletedAt: false },
        ],
        threads: [
          { id: "deleted", deletedAt },
          { id: "conflict", deletedAt },
          { projectId: "wrong", deletedAt },
        ],
        archivedThreads: [{ id: "conflict", archivedAt: deletedAt }],
      },
      undefined,
      endpoint,
      "t",
      async () => [],
    );
    expect(result.deletions).toEqual({ projectIds: ["removed"], threadIds: ["deleted"] });
  });
});
