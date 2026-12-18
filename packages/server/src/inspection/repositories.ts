import {
  PullRequestCheck,
  PullRequestDetail,
  PullRequestListCursors,
  PullRequestListEntry,
  PullRequestListProjectError,
  PullRequestProviderSummary,
  PullRequestSummary,
  RepositoryIdentity,
  VcsStatusStreamEvent,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { jsonUtf8ByteLength, truncateStringToUtf8Bytes } from "../mcp/mcpResponseBudget.ts";
import { newId, sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import { epochMillis } from "../time.ts";
import {
  boundedInspectionRead,
  classifyInspectionError,
  inspectionFailure,
  INSPECTION_READ_TIMEOUT_MS,
} from "./diagnostics.ts";
import type { InspectionContext, InspectionPage } from "./types.ts";

const ITEM_BUDGET = 14_000;
const safeText = (value: string, bytes = 256) =>
  truncateStringToUtf8Bytes(redactCredentials(value), bytes);
const unavailable = (reason: string): InspectionPage => ({
  status: "unverifiable",
  reason,
  items: [],
});
const restart = () => unavailable("The inventory or cursor changed. Restart the inspection.");

const isIdentity = Schema.is(
  Schema.Struct({
    ...Struct.pick(RepositoryIdentity.fields, [
      "displayName",
      "owner",
      "name",
      "provider",
      "rootPath",
    ]),
    canonicalKey: Schema.optional(RepositoryIdentity.fields.canonicalKey),
  }),
);
const isVcsEvent = Schema.is(VcsStatusStreamEvent);
const WINDOWS_DRIVE_ROOT = /^[A-Za-z]:[\\/]/;
const INVALID_WINDOWS_SEGMENT = /[:*?"<>|\p{Cc}]/u;

// Git reports forward slashes on Windows while the VCS driver normalizes to backslashes.
// Compare separators only for unambiguous absolute Windows drive roots, independent of the
// inspector's OS, preserving case, raw paths and POSIX literal backslashes.
function isAbsoluteWindowsRoot(value: string): boolean {
  if (!WINDOWS_DRIVE_ROOT.test(value)) return false;
  const rest = value.slice(3);
  if (rest.length === 0) return true;
  if (/[\\/]$/.test(rest)) return false;
  return rest
    .split(/[\\/]/)
    .every(
      (segment) =>
        segment.length > 0 &&
        segment !== "." &&
        segment !== ".." &&
        !INVALID_WINDOWS_SEGMENT.test(segment),
    );
}

function sameRepositoryRoot(left: string, right: string): boolean {
  if (left === right) return true;
  return (
    isAbsoluteWindowsRoot(left) &&
    isAbsoluteWindowsRoot(right) &&
    left.replaceAll("\\", "/") === right.replaceAll("\\", "/")
  );
}

// Repository identifiers are selectors, never remote URLs or credentials. Reject rather than
// shortening one and accidentally selecting a different repository on a numbered read.
function safeRepository(value: string) {
  return (
    value.length <= 512 &&
    value === value.trim() &&
    value === redactCredentials(value) &&
    value
      .split("/")
      .every((part) => part !== "." && part !== ".." && /^[\p{L}\p{M}\p{N}_. +%-]+$/u.test(part))
  );
}

export function repositoryAssociation(project: InspectionContext["project"]) {
  const identity = project.repositoryIdentity;
  // T3's shell peeks at its enrichment cache. A cold cache and a failed lookup
  // both produce null, and even a positive identity may predate a remote change.
  if (!isIdentity(identity)) return { status: "unverifiable" as const };
  const repository =
    identity.displayName ??
    (identity.owner && identity.name ? identity.owner + "/" + identity.name : undefined);
  const key = identity.canonicalKey;
  // Only return T3's canonical host/path. The locator and origin can contain authenticated URLs.
  const canonicalKey =
    key &&
    key.length <= 640 &&
    key === redactCredentials(key) &&
    /^[\w.-]+(?::\d+)?\//.test(key) &&
    safeRepository(key.slice(key.indexOf("/") + 1))
      ? key
      : undefined;
  const selector = repository && safeRepository(repository) ? repository : undefined;
  if (!selector && !canonicalKey) return { status: "unverifiable" as const };
  return {
    status: "available" as const,
    source: "project_shell" as const,
    ...(selector && { repository: selector }),
    ...(canonicalKey && { canonicalKey }),
    ...(identity.provider && { provider: identity.provider }),
  };
}

function scope(ctx: InspectionContext) {
  return [
    ctx.spaceId,
    ctx.environmentId,
    ctx.projectId,
    ctx.project.workspaceRoot,
    repositoryAssociation(ctx.project),
    ctx.project.trackedFolders?.map((folder) => folder.path),
    ctx.repository,
    ctx.host,
    ctx.pullRequestNumber,
    ctx.shared,
  ];
}

function pageStart(ctx: InspectionContext, fingerprint: string, count: number) {
  if (!ctx.cursor) return 0;
  const start = Number(ctx.cursor.split(".")[0]);
  return Number.isSafeInteger(start) &&
    start > 0 &&
    start < count &&
    ctx.cursor === start + "." + fingerprint
    ? start
    : null;
}

async function repositoryAt(ctx: Pick<InspectionContext, "project" | "rpc">, cwd: string) {
  // A passive first snapshot avoids retaining a refresh loop or pulling into a checkout.
  // Never send a caller's path. Only project metadata selected by the gateway supplies cwd.
  const snapshot = await boundedInspectionRead(
    ctx.rpc<unknown>(
      WS_METHODS.subscribeVcsStatus,
      { cwd, includeRemote: false, omitWorkingTreeFiles: true },
      { stream: true, firstChunkOnly: true },
    ),
  ).catch((error: unknown) => {
    throw classifyInspectionError(error);
  });
  const base = {
    workspaceRoot: safeText(cwd, 1024),
    role: cwd === ctx.project.workspaceRoot ? "root" : "tracked_folder",
  };
  if (!isVcsEvent(snapshot) || snapshot._tag !== "snapshot")
    throw inspectionFailure("invalid_snapshot");
  const { local, remote } = snapshot;
  const identity = ctx.project.repositoryIdentity;
  const association = cwd === ctx.project.workspaceRoot ? repositoryAssociation(ctx.project) : null;
  if (!local.isRepo) {
    if (association?.status === "available") throw inspectionFailure("association_unknown");
    return { ...base, status: "absent" as const };
  }
  const tree = local.workingTree;
  const conflict =
    isIdentity(identity) &&
    identity.rootPath &&
    tree.rootPath &&
    !sameRepositoryRoot(identity.rootPath, tree.rootPath);
  return {
    ...base,
    status: "available" as const,
    repositoryRoot: tree.rootPath ? safeText(tree.rootPath, 1024) : null,
    association:
      association?.status === "available" && !conflict && local.hasPrimaryRemote
        ? association
        : local.hasPrimaryRemote || association?.status === "available"
          ? { status: "unverifiable" as const, diagnostic: "association_unknown" as const }
          : { status: "not_associated" as const },
    provider: local.sourceControlProvider?.kind ?? null,
    hasPrimaryRemote: local.hasPrimaryRemote,
    branch: local.refName ? safeText(local.refName) : null,
    isDefaultRef: local.isDefaultRef,
    hasWorkingTreeChanges: local.hasWorkingTreeChanges,
    changedFileCount: tree.fileCount ?? (tree.filesOmitted ? null : tree.files.length),
    insertions: tree.insertions,
    deletions: tree.deletions,
    remote: remote
      ? {
          source: "cached",
          hasUpstream: remote.hasUpstream,
          aheadCount: remote.aheadCount,
          behindCount: remote.behindCount,
        }
      : { status: "unverifiable" },
  };
}

/** A worker starts at the Project root. Tracked folders are readable context,
 * never launch targets. Do not treat an unverifiable snapshot as a confirmed
 * non-repository or checkout with no remote. */
export async function inspectCheckoutRepository(ctx: Pick<InspectionContext, "project" | "rpc">) {
  const root = await repositoryAt(ctx, ctx.project.workspaceRoot);
  if (root.status === "available" && root.association.status === "unverifiable")
    throw inspectionFailure("association_unknown");
  if (
    root.status === "available" &&
    root.association.status === "available" &&
    "canonicalKey" in root.association
  )
    return root.association.canonicalKey;
  return undefined;
}

export async function inspectRepositories(ctx: InspectionContext): Promise<InspectionPage> {
  const paths = [
    ...new Set([
      ctx.project.workspaceRoot,
      ...(ctx.project.trackedFolders ?? []).map((f) => f.path),
    ]),
  ];
  const stamp = sha256Hex(JSON.stringify(["repositories", ...scope(ctx)]));
  const start = pageStart(ctx, stamp, paths.length);
  if (start === null) return restart();
  const items = [];
  let bytes = 0;
  const deadline = epochMillis() + INSPECTION_READ_TIMEOUT_MS;
  for (const cwd of paths.slice(start, start + ctx.limit)) {
    // A failed checkout consumes its own slot. Never carry the shell identity
    // onto a failed row, or publish any rows when access was denied.
    let item;
    try {
      item = await repositoryAt(ctx, cwd);
    } catch (error) {
      const failure = classifyInspectionError(error);
      if (failure.status !== "unverifiable") throw failure;
      item = {
        role: cwd === ctx.project.workspaceRoot ? "root" : "tracked_folder",
        index: start + items.length,
        status: "unverifiable" as const,
        diagnostic: failure.diagnostic ?? "unverified",
        reason: failure.message,
      };
    }
    const size = jsonUtf8ByteLength(item) + 1;
    if (bytes + size > ITEM_BUDGET) break;
    bytes += size;
    items.push(item);
    // Return a continuation instead of paying a full timeout per tracked folder.
    if (epochMillis() >= deadline) break;
  }
  if (!items.length) return unavailable("The repository status exceeded the response limit.");
  const next = start + items.length;
  const complete = start === 0 && next === paths.length;
  const failed = items.find((item) => item.status === "unverifiable");
  const partial = failed && items.some((item) => item.status !== "unverifiable");
  // Tracked folders cannot compensate for a failed Project root.
  const rootFailed = failed?.role === "root";
  return {
    status:
      complete && items.every((item) => item.status === "absent")
        ? "absent"
        : rootFailed || (failed && !items.some((item) => item.status === "available"))
          ? "unverifiable"
          : "available",
    items,
    ...(failed && {
      diagnostic: failed.diagnostic,
      reason: !partial
        ? failed.reason
        : rootFailed
          ? "Partial inventory. The root could not be verified. Tracked folders cannot identify the launch repository."
          : "Partial inventory. Check the failed rows before selecting a Project.",
    }),
    ...(partial && { partial: true }),
    ...(next < paths.length && { nextCursor: next + "." + stamp }),
  };
}

const commonFields = [
  "projectId",
  "provider",
  "repository",
  "number",
  "title",
  "state",
  "headBranch",
  "baseBranch",
  "updatedAt",
  "observedAt",
  "isDraft",
  "mergeability",
] as const;
const isList = Schema.is(
  Schema.Struct({
    entries: Schema.Array(
      Schema.Struct(
        Struct.pick(PullRequestListEntry.fields, [
          ...commonFields,
          "host",
          "reviewDecision",
          "checksState",
          "visibility",
        ]),
      ),
    ),
    providers: Schema.Array(
      Schema.Struct(Struct.pick(PullRequestProviderSummary.fields, ["configured"])),
    ),
    errors: Schema.Array(
      Schema.Struct(Struct.pick(PullRequestListProjectError.fields, ["projectId", "reason"])),
    ),
    truncated: Schema.Boolean,
    nextCursors: PullRequestListCursors,
  }),
);
const summaryFields = Struct.pick(PullRequestSummary.fields, [
  ...commonFields,
  "url",
  "reviewDecision",
  "checksState",
  "headSha",
]);
const isSummary = Schema.is(Schema.Struct(summaryFields));
const isDetail = Schema.is(
  Schema.Struct({
    ...Struct.pick(PullRequestDetail.fields, [
      "projectId",
      "provider",
      "url",
      "repository",
      "number",
      "state",
      "headSha",
      "observedAt",
      "headBranch",
      "baseBranch",
      "updatedAt",
      "visibility",
      "workspaceRoot",
    ]),
    reviewers: Schema.Array(Schema.Unknown),
    checks: Schema.Array(
      Schema.Struct(
        Struct.pick(PullRequestCheck.fields, ["status", "name", "required", "placeholder"]),
      ),
    ),
  }),
);

function prFacts(
  pr: Pick<PullRequestSummary, (typeof commonFields)[number] | "reviewDecision" | "checksState">,
) {
  return {
    provider: pr.provider,
    repository: pr.repository,
    number: pr.number,
    title: safeText(pr.title),
    state: pr.state,
    isDraft: pr.isDraft ?? null,
    headBranch: safeText(pr.headBranch),
    baseBranch: safeText(pr.baseBranch),
    updatedAt: /^\d{4}-\d{2}-\d{2}T[\d:.+-]{5,32}Z?$/.test(pr.updatedAt) ? pr.updatedAt : null,
    observedAt: pr.observedAt ?? null,
    mergeability: pr.mergeability ?? null,
    reviewDecision: pr.reviewDecision ?? "unknown",
    checksState: pr.checksState ?? "unknown",
  };
}

// Only these built-in drivers lack per-PR visibility. TanStack Source can
// hide a PR even on a public repo. Treat new providers conservatively too.
const projectVisibilityOnly = new Set([
  "github",
  "gitlab",
  "azure-devops",
  "gitcafe",
  "forgejo",
  "bitbucket",
  "cursor-origin",
]);
function visibleInSharedProject(pr: Pick<PullRequestListEntry, "provider" | "visibility">) {
  return (
    pr.visibility === "public" ||
    (pr.visibility === undefined && projectVisibilityOnly.has(pr.provider))
  );
}

function safeHost(value: string) {
  return (
    value.length <= 260 &&
    value === redactCredentials(value) &&
    /^(?:[\w.-]+|\[[a-f\d:]+\])(?::\d{1,5})?$/i.test(value)
  );
}

// Summary and detail lack T3's list-only host field. Compare authorities,
// never expose provider URLs, which may contain user info or query tokens.
function urlHost(url: string) {
  try {
    const parsed = new URL(url);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && safeHost(parsed.host)) {
      return parsed.host;
    }
  } catch {
    // Missing or malformed evidence cannot identify the forge.
  }
  return undefined;
}

// T3 derives host-specific selectors for Azure DevOps and GitCafe. Use its
// project-scoped resolver for those and for projects spanning multiple repositories.
function matchesProject(ctx: InspectionContext, repository: string) {
  if (!safeRepository(repository)) return false;
  const identity = repositoryAssociation(ctx.project);
  return (
    Boolean(ctx.project.trackedFolders?.length) ||
    identity.status !== "available" ||
    !identity.repository ||
    identity.provider === "azure-devops" ||
    identity.provider === "gitcafe" ||
    repository.toLowerCase() === identity.repository.toLowerCase()
  );
}

// A numbered lookup must not include a host. T3 can resolve host-qualified reads
// against a different project or a public host. A hostless ref requires a project match.
async function inspectNumber(ctx: InspectionContext, number: number): Promise<InspectionPage> {
  const identity = repositoryAssociation(ctx.project);
  const primary = identity.status === "available" ? identity.repository : undefined;
  const tracked = Boolean(ctx.project.trackedFolders?.length);
  const repository = ctx.repository ?? (tracked ? undefined : primary);
  if (!repository || (tracked && !ctx.host)) {
    return unavailable(
      "Specify the exact repository and host from the project's pull request inventory.",
    );
  }
  if (!matchesProject(ctx, repository) || (ctx.host !== undefined && !safeHost(ctx.host)))
    return unavailable("The reference could not be matched to the project's repository metadata.");
  const primaryHost =
    !tracked && identity.status === "available"
      ? identity.canonicalKey?.split("/")[0]?.toLowerCase()
      : undefined;
  const expectedHost = ctx.host?.toLowerCase() ?? primaryHost;
  const ref = { projectId: ctx.projectId, repository, number, allowStale: false };
  const summary = await ctx.rpc<unknown>(WS_METHODS.pullRequestsSummary, ref);
  if (
    !isSummary(summary) ||
    summary.projectId !== ctx.projectId ||
    summary.number !== number ||
    summary.repository.toLowerCase() !== repository.toLowerCase()
  ) {
    return unavailable("The pull request summary did not match the project and reference.");
  }
  const host = urlHost(summary.url);
  if (!host || (expectedHost && host !== expectedHost))
    return unavailable(
      "The project resolver did not identify this pull request on the requested host.",
    );
  const detail = await ctx.rpc<unknown>(WS_METHODS.pullRequestsDetail, ref);
  if (
    !isDetail(detail) ||
    detail.projectId !== ctx.projectId ||
    detail.repository !== summary.repository ||
    urlHost(detail.url) !== host ||
    (detail.workspaceRoot !== ctx.project.workspaceRoot &&
      !ctx.project.trackedFolders?.some((folder) => folder.path === detail.workspaceRoot)) ||
    detail.number !== number ||
    detail.provider !== summary.provider ||
    detail.state !== summary.state ||
    detail.baseBranch !== summary.baseBranch ||
    detail.headBranch !== summary.headBranch ||
    (summary.headSha && detail.headSha && summary.headSha !== detail.headSha)
  ) {
    return unavailable(
      "The pull request changed or its details could not be matched. Retry the inspection.",
    );
  }
  if (ctx.shared && !visibleInSharedProject(detail)) {
    return {
      status: "inaccessible",
      items: [],
      reason:
        "The pull request is private or its visibility could not be verified for this shared Project.",
    };
  }

  const checks = detail.checks.filter((c) => !c.placeholder);
  const stamp = sha256Hex(
    JSON.stringify([
      "checks",
      ...scope(ctx),
      host,
      detail.repository,
      detail.headSha,
      summary.headSha,
      checks.map((c) => [c.name, c.status, c.required]),
    ]),
  );
  const start = pageStart(ctx, stamp, checks.length);
  if (start === null) return restart();
  const headSha = detail.headSha ?? summary.headSha;
  const verifiedSha = headSha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(headSha) ? headSha : null;
  const item = {
    ...prFacts(summary),
    host,
    headSha: verifiedSha,
    headShaStatus: verifiedSha ? "available" : "unverifiable",
    headShaSource: !verifiedSha
      ? null
      : detail.headSha && summary.headSha
        ? "summary_and_detail"
        : detail.headSha
          ? "detail"
          : "summary",
    detailObservedAt: detail.observedAt ?? null,
    reviewerCount: detail.reviewers.length,
    listedCheckCount: checks.length,
    checksIncomplete: checks.length !== detail.checks.length,
    checkOffset: start,
  };
  let bytes = jsonUtf8ByteLength(item);
  const page = [];
  for (const check of checks.slice(start, start + ctx.limit)) {
    const row = {
      name: safeText(check.name),
      status: check.status,
      required: check.required ?? null,
    };
    bytes += jsonUtf8ByteLength(row) + 1;
    if (bytes > ITEM_BUDGET) break;
    page.push(row);
  }
  const next = start + page.length;
  return {
    status: "available",
    items: [{ ...item, checks: page }],
    ...(next < checks.length && { nextCursor: next + "." + stamp }),
  };
}

// T3 pages each repository independently and issues opaque per-forge continuation
// values. Keep those out of model-visible text. Store only bounded, short-lived
// cursor state. Every continuation revalidates the scope and reads T3 again.
interface Continuation {
  readonly scopeKey: string;
  readonly cursors?: PullRequestListCursors;
  readonly offset: number;
  readonly fingerprint?: string;
  readonly expiresAt: number;
}
const continuations = new Map<string, Continuation>();

function remember(value: Omit<Continuation, "expiresAt">) {
  const now = epochMillis();
  for (const [key, entry] of continuations) {
    if (continuations.size < 128 && entry.expiresAt > now) break;
    continuations.delete(key);
  }
  const key = newId("prs");
  continuations.set(key, { ...value, expiresAt: now + 10 * 60_000 });
  return key;
}

async function listPullRequests(ctx: InspectionContext): Promise<InspectionPage> {
  const { limit } = ctx;
  const scopeKey = sha256Hex(JSON.stringify([...scope(ctx), limit]));
  const previous = ctx.cursor ? continuations.get(ctx.cursor) : undefined;
  if (
    ctx.cursor &&
    (!previous || previous.scopeKey !== scopeKey || previous.expiresAt <= epochMillis())
  )
    return restart();
  const cursors = previous?.cursors;
  const result = await ctx.rpc<unknown>(WS_METHODS.pullRequestsList, {
    projectId: ctx.projectId,
    state: "all",
    involvement: "all",
    limit,
    ...(cursors && { cursors }),
  });
  if (
    !isList(result) ||
    result.entries.some(
      (pr) =>
        pr.projectId !== ctx.projectId || !safeHost(pr.host) || !matchesProject(ctx, pr.repository),
    ) ||
    result.errors.some((e) => e.projectId !== ctx.projectId)
  ) {
    return unavailable("The pull request inventory could not be verified for this project.");
  }
  const entries = ctx.shared ? result.entries.filter(visibleInSharedProject) : result.entries;
  const restricted = entries.length !== result.entries.length;
  const fingerprint = sha256Hex(
    JSON.stringify(
      entries.map((pr) => [pr.provider, pr.host, pr.repository, pr.number, pr.updatedAt]),
    ),
  );
  if (previous?.fingerprint && previous.fingerprint !== fingerprint) return restart();
  const start = previous?.offset ?? 0;
  let bytes = 0;
  const items = [];
  for (const entry of entries.slice(start, start + limit)) {
    const item = { ...prFacts(entry), host: entry.host, headShaStatus: "detail_required" };
    const size = jsonUtf8ByteLength(item) + 1;
    if (bytes + size > ITEM_BUDGET) break;
    bytes += size;
    items.push(item);
  }
  const next = start + items.length;
  const hasMore = Object.keys(result.nextCursors).length > 0;
  const canAdvance =
    hasMore &&
    jsonUtf8ByteLength(result.nextCursors) <= 64_000 &&
    JSON.stringify(result.nextCursors) !== JSON.stringify(cursors);
  const nextCursor =
    next < entries.length
      ? remember({ scopeKey, ...(cursors && { cursors }), offset: next, fingerprint })
      : canAdvance
        ? remember({ scopeKey, cursors: result.nextCursors, offset: 0 })
        : undefined;
  const partial =
    restricted ||
    result.errors.length > 0 ||
    result.providers.some((p) => !p.configured) ||
    ((hasMore || result.truncated) && !canAdvance);
  if (!items.length && !nextCursor) {
    if (restricted)
      return {
        status: "inaccessible",
        items,
        reason:
          "The pull requests are private or their visibility could not be verified for this shared Project.",
      };
    if (result.errors.some((e) => e.reason === "forbidden" || e.reason === "unauthenticated"))
      return {
        status: "inaccessible",
        reason: "The provider denied access to pull requests.",
        items,
      };
    if (partial)
      return unavailable("The provider could not return a complete pull request inventory.");
    if (!result.providers.length) return unavailable("No pull request provider could be verified.");
    return { status: "absent", items };
  }
  return {
    status: "available",
    items,
    ...(nextCursor && { nextCursor }),
    ...(partial && { reason: "Partial inventory. Some pull requests could not be verified." }),
  };
}

// Local errors are tagged directly. A remote worker carries the same tag inside
// the typed WS exit cause. Never classify by message text or return provider errors.
function pullRequestFailure(cause: unknown, depth = 0): InspectionPage | undefined {
  if (!cause || typeof cause !== "object" || depth > 8) return undefined;
  if (Array.isArray(cause)) {
    for (const entry of cause) {
      const result = pullRequestFailure(entry, depth + 1);
      if (result) return result;
    }
    return undefined;
  }
  const value = cause as Record<string, unknown>;
  if (value._tag === "PullRequestOperationError") {
    if (value.operation === "resolveRepository" && value.cause === undefined)
      return { status: "not_associated", items: [] };
    const provider = pullRequestFailure(value.cause, depth + 1);
    if (provider?.status === "inaccessible" || provider?.status === "unverifiable") return provider;
    if (value.reason === "not-found" && value.operation !== "list")
      return { status: "absent", items: [] };
    return unavailable("The provider could not verify the pull request inventory.");
  }
  // GitHub also returns a miss when the credential cannot see the repository.
  // Its access hint can identify the account, so only check for its presence.
  if (
    (value._tag === "PullRequestProviderError" &&
      value.reason === "not-found" &&
      value.accessHint !== undefined) ||
    (value._tag === "GitHubApiNotFoundError" && value.repositoryVisible !== true)
  )
    return unavailable("The provider could not confirm access to the repository.");
  if (
    value._tag === "PullRequestProviderError" &&
    (value.reason === "forbidden" || value.reason === "unauthenticated")
  ) {
    return {
      status: "inaccessible",
      items: [],
      reason: "The provider denied access to pull requests.",
    };
  }
  if (value._tag === "PullRequestUnavailableError") {
    if (value.reason === "cli-unauthenticated")
      return { status: "inaccessible", items: [], reason: "The provider requires authentication." };
    if (value.reason === "repository-without-project")
      return { status: "not_associated", items: [] };
    return unavailable("The project has no usable pull request provider.");
  }
  return (
    pullRequestFailure(value.error, depth + 1) ??
    pullRequestFailure(value.failure, depth + 1) ??
    pullRequestFailure(value.cause, depth + 1)
  );
}

// A verifier must keep existing proof when the provider could be concealing the repository.
export function isVerifiedPullRequestMiss(error: unknown): boolean {
  return pullRequestFailure(error)?.status === "absent";
}

export async function inspectPullRequests(ctx: InspectionContext): Promise<InspectionPage> {
  try {
    return ctx.pullRequestNumber === undefined
      ? await listPullRequests(ctx)
      : await inspectNumber(ctx, ctx.pullRequestNumber);
  } catch (error) {
    const known = pullRequestFailure(error);
    // A hostless resolver can report a miss from the first of several
    // matching remotes. Without a PR URL that miss proves nothing about
    // the requested forge.
    if (known?.status === "absent" && ctx.host !== undefined) {
      const identity = repositoryAssociation(ctx.project);
      if (
        ctx.project.trackedFolders?.length ||
        identity.status !== "available" ||
        identity.canonicalKey?.split("/")[0]?.toLowerCase() !== ctx.host.toLowerCase()
      )
        return unavailable("The provider could not confirm a result on the requested host.");
    }
    if (known) return known;
    throw error;
  }
}
