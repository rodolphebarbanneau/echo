import { managedThreadKey } from "@echo/client/sync";
import {
  workerThreadTitle,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  type LinkRemovalReview,
} from "@echo/contracts";
import { projectKey } from "../sidebar/internalProjects";

type ThreadIdentity = {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly branch: string | null;
  readonly updatedAt: string;
};
type ThreadLabels = {
  readonly t3ProjectLookup: ReadonlyMap<string, { readonly title: string }>;
  readonly envNames: ReadonlyMap<string, string>;
};

export function describeThread(thread: ThreadIdentity, labels: ThreadLabels) {
  const { environmentId, projectId, id } = thread;
  const key = projectKey(environmentId, projectId);
  const title = workerThreadTitle(thread.title, id) ?? "Untitled thread";
  const project =
    workerThreadTitle(labels.t3ProjectLookup.get(key)?.title, projectId) ?? "Project unavailable";
  const machine = workerThreadTitle(labels.envNames.get(environmentId), environmentId);
  const branch = workerThreadTitle(thread.branch, id);
  const context = [project, branch, machine].filter(Boolean).join(" · ");
  return { title, context, updatedAt: thread.updatedAt };
}

export function linkCandidates(
  threads: readonly ThreadIdentity[],
  existing: ReadonlySet<string>,
  members: ReadonlySet<string>,
  eligible: ReadonlySet<EnvironmentId>,
  labels: ThreadLabels,
  search: string,
) {
  const query = search.trim().toLowerCase();
  const candidates = [];
  for (const thread of threads) {
    if (!eligible.has(thread.environmentId)) continue;
    const key = managedThreadKey(thread.environmentId, thread.id);
    if (existing.has(key)) continue;
    const display = describeThread(thread, labels);
    if (
      query &&
      ![display.title, display.context].some((value) => value.toLowerCase().includes(query))
    )
      continue;
    candidates.push({
      thread,
      key,
      display,
      member: members.has(projectKey(thread.environmentId, thread.projectId)),
    });
  }
  return candidates.sort((a, b) => Number(b.member) - Number(a.member));
}

export function unlinkImpact(review: LinkRemovalReview) {
  if (review.role !== "proof" || !review.met) {
    return {
      action: "Unlink",
      message: "This removes only the link. The conversation and check status stay the same.",
    };
  }
  const proof = review.proofKind === "verifier" ? "Echo’s verification" : "the current proof note";
  const reopen = review.closeMode === "all_checks" && review.goalStatus === "achieved";
  const goalChange = reopen ? "reopens the Goal" : "keeps the Goal " + review.goalStatus;
  return {
    action: "Unlink and mark unmet",
    message: `This clears ${proof}, marks the check unmet and ${goalChange}. The conversation and other links stay available.`,
  };
}
