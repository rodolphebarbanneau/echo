import { managedThreadKey } from "@echo/client/sync";
import type { EnvironmentId, ProjectId, ThreadId, LinkRemovalReview } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { projectKey } from "../sidebar/internalProjects";
import { describeThread, linkCandidates, unlinkImpact } from "./goalThreads";

const personal = "master" as EnvironmentId;
const remote = "remote" as EnvironmentId;
function thread(i: number, environmentId = personal) {
  return {
    id: ("thread-" + i) as ThreadId,
    projectId: ("project-" + i) as ProjectId,
    title: "Draft review",
    branch: i === 0 ? null : "main",
    environmentId,
    updatedAt: "2026-10-10T09:00:00Z",
  };
}
function picker(count: number) {
  const threads = Array.from({ length: count }, (_, i) => thread(i));
  const labels = {
    t3ProjectLookup: new Map(
      threads.map((t, i) => [
        projectKey(personal, t.projectId),
        { title: i === count - 1 ? "Handbook" : "Tutorial " + i },
      ]),
    ),
    envNames: new Map([
      [personal, "Personal"],
      [remote, "Studio"],
    ]),
  };
  return { threads, labels };
}
describe("Goal link selection", () => {
  it.each([0, 1, 24, 25, 133])("keeps all %i matches available to paging", (count) => {
    const { threads, labels } = picker(count);
    const matches = linkCandidates(
      threads,
      new Set(),
      new Set(),
      new Set([personal]),
      labels,
      "Draft review",
    );
    expect(matches.map(({ thread }) => thread)).toEqual(threads);
    const target = linkCandidates(
      threads,
      new Set(),
      new Set(),
      new Set([personal]),
      labels,
      " handbook ",
    );
    expect(target.map(({ thread }) => thread)).toEqual(count > 0 ? threads.slice(-1) : []);
  });
  it("places Space members first and scopes titles, access and exclusions per environment", () => {
    const { threads, labels } = picker(3);
    const other = thread(0, remote);
    labels.t3ProjectLookup.set(projectKey(remote, other.projectId), { title: "Private handbook" });
    const member = new Set([projectKey(remote, other.projectId)]);
    const existing = new Set([managedThreadKey(personal, other.id)]);
    const all = [...threads, other];
    const visible = linkCandidates(all, existing, member, new Set([personal, remote]), labels, "");
    expect(visible.map(({ thread }) => thread)).toEqual([other, ...threads.slice(1)]);
    expect(visible[0]?.display.context).toBe("Private handbook · Studio");
    expect(linkCandidates(all, existing, member, new Set([personal]), labels, "private")).toEqual(
      [],
    );
    expect(linkCandidates(all, existing, member, new Set([personal]), labels, "main")).toHaveLength(
      2,
    );
  });
  it("does not substitute routing keys or native placeholders for a title", () => {
    const { labels } = picker(0);
    const first = thread(0);
    labels.envNames.set(personal, personal);
    for (const title of [first.id, "New thread", "Untitled thread", ""]) {
      expect(describeThread({ ...first, title }, labels)).toMatchObject({
        title: "Untitled thread",
        context: "Project unavailable",
      });
    }
  });
});
describe("unlink consequences", () => {
  const proof = {
    role: "proof",
    met: true,
    proofKind: "verifier",
    closeMode: "all_checks",
    goalStatus: "achieved",
  } as LinkRemovalReview;
  it("warns about reopening only for all-checks achieved Goals", () => {
    expect(unlinkImpact(proof).message).toContain("reopens");
    for (const current of [
      { ...proof, goalStatus: "paused" as const },
      { ...proof, closeMode: "standing" as const },
      { ...proof, closeMode: "manual" as const },
    ]) {
      expect(unlinkImpact(current).message).not.toContain("reopens");
      expect(unlinkImpact(current).action).toBe("Unlink and mark unmet");
    }
    expect(unlinkImpact({ ...proof, met: false }).action).toBe("Unlink");
    expect(unlinkImpact({ ...proof, role: "works_for" }).action).toBe("Unlink");
  });
});
