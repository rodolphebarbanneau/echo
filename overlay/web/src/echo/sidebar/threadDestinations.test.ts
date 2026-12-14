import type { EnvironmentId, ProjectId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { SidebarProjectSnapshot } from "../t3";
import {
  currentThreadProject,
  linkedDestinations,
  partitionDestinations,
  splitProjectGroups,
} from "./threadDestinations";
import { internalProjectKeys, publicThreads } from "./internalProjects";

const env = "a" as EnvironmentId;
const remote = "b" as EnvironmentId;
const id = "repo" as ProjectId;
const local = { environmentId: env, projectId: id };
const worker = { environmentId: remote, projectId: id };
const member = {
  id,
  environmentId: env,
  title: "Site",
  workspaceRoot: "/src/site",
  environmentLabel: "Local",
  physicalProjectKey: "a:/src/site",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:00:00.000Z",
};
const other = {
  ...member,
  environmentId: remote,
  environmentLabel: "Worker",
  physicalProjectKey: "b:/src/site",
};
const grouped: SidebarProjectSnapshot = {
  ...member,
  projectKey: "site",
  displayName: "Site",
  memberProjects: [member, other],
  memberProjectRefs: [local, worker],
  groupedProjectCount: 2,
  environmentPresence: "mixed",
  allRemoteMembersAreDesktopLocal: false,
  allRemoteMembersAreWsl: false,
  remoteEnvironmentLabels: ["Worker"],
  pinned: false,
  archived: false,
};

describe("New thread", () => {
  const orchestrator = { value: "new-thread-in:orchestrator" };
  const scratch = { value: "new-thread-in:no-project" };
  const first = { value: "new-thread-in:a:repo" };
  const second = { value: "new-thread-in:b:repo" };
  it.each([[], [first], [first, second]].map((items) => ({ items })))(
    "keeps the Orchestrator first with $items",
    ({ items }) => {
      const groups = partitionDestinations([...items, scratch], orchestrator, null);
      expect(groups.conversations).toEqual([orchestrator, scratch]);
      expect(groups.projects).toEqual(items);
      expect(groups.others).toEqual([]);
    },
  );

  it("only offers linked checkouts in the current Space, including empty Spaces", () => {
    const items = [first, scratch, second];
    expect(partitionDestinations(items, orchestrator, linkedDestinations([]))).toEqual({
      conversations: [orchestrator, scratch],
      projects: [],
      others: [first, second],
    });
    const linked = linkedDestinations([worker]);
    expect(partitionDestinations(items, orchestrator, linked)).toEqual({
      conversations: [orchestrator, scratch],
      projects: [second],
      others: [first],
    });
    expect(partitionDestinations([], orchestrator, linked).conversations).toEqual([orchestrator]);
  });

  it("isolates preferred native checkout selection for mixed project groups", () => {
    const groups = [grouped];
    expect(splitProjectGroups(groups, null)).toBe(groups);
    expect(splitProjectGroups(groups, linkedDestinations([local, worker]))[0]).toBe(grouped);
    const split = splitProjectGroups(groups, linkedDestinations([worker]));
    expect(split.map((group) => group.memberProjects)).toEqual([[other], [member]]);
    expect(split.map((group) => group.memberProjectRefs)).toEqual([[worker], [local]]);
    expect(grouped.memberProjects).toEqual([member, other]);
    expect(split[0]?.projectKey).not.toEqual(split[1]?.projectKey);
  });

  it("only skips the picker for a valid current thread or draft", () => {
    expect(currentThreadProject({}, [member])).toBeNull();
    expect(currentThreadProject({ activeDraftThread: worker }, [member])).toBeNull();
    expect(currentThreadProject({ activeDraftThread: worker }, [member, other])).toEqual(worker);
    expect(currentThreadProject({ activeThread: local }, [member])).toEqual(local);
    expect(
      currentThreadProject({ activeThread: local }, [{ ...member, archivedAt: "today" }]),
    ).toBeNull();
    expect(
      currentThreadProject({ activeThread: local }, [
        { ...member, workspaceRoot: "/root/.echo/orchestrators/root" },
      ]),
    ).toBeNull();
  });

  it("does not suppress a worker's native threads sharing the ID of an internal project", () => {
    const hidden = internalProjectKeys([
      { ...member, workspaceRoot: "/root/.echo/orchestrators/root" },
      other,
    ]);
    expect(publicThreads([local, worker], hidden)).toEqual([worker]);
    const threads = [local, worker];
    expect(publicThreads(threads, new Set())).toBe(threads);
  });
});
