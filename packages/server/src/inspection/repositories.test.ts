import type { EnvironmentId, ProjectId, SpaceId } from "@echo/contracts";
import { WS_METHODS } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  classifyInspectionError,
  inspectionDiagnostic,
  INSPECTION_READ_TIMEOUT_MS,
} from "./diagnostics.ts";
import {
  inspectCheckoutRepository,
  inspectPullRequests,
  inspectRepositories,
  repositoryAssociation,
} from "./repositories.ts";
import type { InspectionContext } from "./types.ts";

const projectId = "project" as ProjectId;
const project = {
  name: "Display name only",
  workspaceRoot: "/workspace",
  repositoryIdentity: {
    displayName: "team/repo",
    canonicalKey: "example.org/team/repo",
    provider: "github",
    locator: { remoteUrl: "https://user:secret@example.org/team/repo", remoteName: "origin" },
    origin: { remoteUrl: "https://secret@example.org/source" },
  },
};
const first = {
  projectId,
  provider: "github",
  host: "example.org",
  repository: "team/repo",
  number: 5,
  state: "closed",
  title: "Fix token=secret",
  isDraft: false,
  mergeability: "unknown",
  headBranch: "work",
  baseBranch: "main",
  updatedAt: "2026-01-01T10:00:00Z",
  observedAt: 123,
  checksState: "pending",
  reviewDecision: "changes-requested",
  author: { login: "secret" },
  url: "https://user:secret@example.org/team/repo/pull/5",
};
const list = {
  providers: [{ configured: true, detail: "secret" }],
  viewers: { "example.org": "secret" },
  entries: [first],
  errors: [],
  truncated: false,
  nextCursors: {},
};
const summary = { ...first, headSha: "a".repeat(40) };
const detail = {
  ...summary,
  workspaceRoot: project.workspaceRoot,
  body: "secret",
  reviewers: [{ login: "secret" }],
  checks: [
    { name: "Lint", status: "success", required: true, url: "secret" },
    { name: "Unavailable", status: "pending", placeholder: true },
    { name: "Test", status: "pending", description: "secret" },
  ],
};
const snapshot = {
  _tag: "snapshot",
  local: {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "feature",
    hasWorkingTreeChanges: true,
    workingTree: {
      rootPath: "/workspace",
      files: [{ path: "secret", insertions: 2, deletions: 0 }],
      fileCount: 4,
      insertions: 2,
      deletions: 0,
    },
  },
  remote: { hasUpstream: true, aheadCount: 2, behindCount: 1, pr: null },
};

function context(results: readonly unknown[], extra: Partial<InspectionContext> = {}) {
  const calls: unknown[] = [];
  const ctx: InspectionContext = {
    project,
    projectId,
    spaceId: "space" as SpaceId,
    environmentId: "host" as EnvironmentId,
    limit: 10,
    shared: false,
    canReadThread: () => false,
    readThread: async () => {
      throw new Error("Unrelated thread access");
    },
    rpc: async <T>(method: string, payload: unknown, options?: unknown) => {
      const result = results[calls.length];
      calls.push([method, payload, options]);
      if (result === undefined) throw new Error("Unexpected RPC " + method);
      if (result instanceof Error) throw result;
      return result as T;
    },
    ...extra,
  };
  return { ctx, calls };
}

describe("Repository inventory", () => {
  it("uses only recognized T3 causes and gives a denied read priority over a checkout error", () => {
    const lock = {
      _tag: "GitCommandError",
      operation: "GitVcsDriver.statusDetails.indexPath",
      detail: "Git index is locked. Status will resume when the index lock is removed.",
      cwd: "/secret/work",
    };
    const wrapped = (failure: unknown) => new Error("secret", { cause: [{ failure }] });
    for (const [error, diagnostic] of [
      [wrapped(lock), "git_index_locked"],
      [wrapped({ ...lock, detail: "Failed to check the Git index lock." }), "git_index_check"],
      [wrapped({ ...lock, detail: "secret", cause: { code: "EPERM" } }), "git_file_access"],
      [
        wrapped({ ...lock, operation: "GitVcsDriver.statusDetails.status", detail: "secret" }),
        "git_status_failed",
      ],
      [wrapped({ ...lock, operation: "GitVcsDriver.statusDetails.numstat" }), "git_diff_failed"],
      [
        wrapped({ ...lock, operation: "GitVcsDriver.statusDetails.primaryRemoteExists" }),
        "git_remote_failed",
      ],
      [
        wrapped({
          _tag: "GitManagerError",
          cause: {
            ...lock,
            operation: "GitVcsDriver.statusDetails.status",
            detail: "Git index unreadable.",
          },
        }),
        "git_index_unreadable",
      ],
      [
        wrapped({
          ...lock,
          operation: "GitVcsDriver.statusDetails.status",
          detail: "Git file access denied.",
        }),
        "git_file_access",
      ],
      [
        wrapped({
          ...lock,
          operation: "GitVcsDriver.statusDetails.status",
          detail: "Git ownership check failed.",
        }),
        "git_ownership",
      ],
      [wrapped({ ...lock, operation: "other" }), "vcs_error"],
      [wrapped({ ...lock, detail: "Git command timed out." }), "vcs_timeout"],
      [wrapped({ _tag: "VcsProcessTimeoutError" }), "vcs_timeout"],
      [wrapped({ _tag: "GitManagerError", detail: "secret" }), "vcs_error"],
      [new Error(lock.detail), "unverified"],
      [wrapped({ code: "ECONNREFUSED" }), "transport"],
      [wrapped({ code: "ETIMEDOUT" }), "timeout"],
      [
        wrapped({ _tag: "InspectionError", message: "secret", diagnostic: "transport" }),
        "unverified",
      ],
      [wrapped([lock, { _tag: "EnvironmentAuthorizationError" }]), "access_denied"],
    ] as const) {
      expect(inspectionDiagnostic(error)).toBe(diagnostic);
      const safe = classifyInspectionError(error);
      expect(safe.diagnostic).toBe(diagnostic);
      expect(safe.status).toBe(diagnostic === "access_denied" ? "inaccessible" : "unverifiable");
      expect(JSON.stringify(safe)).not.toContain("secret");
    }
  });

  it("keeps verified siblings, counts failed folders in the cursor and never adopts one as the root", async () => {
    const failure = new Error("token=secret");
    const { ctx, calls } = context([snapshot, failure, snapshot, failure, snapshot, failure], {
      project: { ...project, trackedFolders: [{ path: "/bad" }, { path: "/last" }] },
      limit: 2,
    });
    const first = await inspectRepositories(ctx);
    expect(first).toMatchObject({
      status: "available",
      partial: true,
      items: [
        { role: "root", association: { canonicalKey: "example.org/team/repo" } },
        { role: "tracked_folder", status: "unverifiable", diagnostic: "unverified" },
      ],
    });
    expect(JSON.stringify(first)).not.toContain("secret");
    const last = await inspectRepositories({ ...ctx, cursor: first.nextCursor! });
    expect(last.items).toMatchObject([{ workspaceRoot: "/last" }]);
    expect(last.nextCursor).toBeUndefined();
    const rootFailed = await inspectRepositories(ctx);
    expect(rootFailed).toMatchObject({
      status: "unverifiable",
      partial: true,
      items: [
        { role: "root", status: "unverifiable" },
        { role: "tracked_folder", status: "available" },
      ],
    });
    expect(rootFailed.items[0]).not.toHaveProperty("association");
    await expect(inspectCheckoutRepository(ctx)).rejects.toMatchObject({
      status: "unverifiable",
      diagnostic: "unverified",
    });
    expect(calls).toHaveLength(6);
  });

  it("accepts a slow first snapshot on both paths and bounds a stalled page with a continuation", async () => {
    vi.useFakeTimers();
    try {
      const pending = Promise.withResolvers<typeof snapshot>();
      const { ctx, calls } = context(
        [pending.promise, pending.promise, new Promise(() => {}), snapshot],
        {
          project: { ...project, trackedFolders: [{ path: "/later" }] },
        },
      );
      const checkout = inspectCheckoutRepository(ctx);
      const page = inspectRepositories({ ...ctx, limit: 1 });
      await vi.advanceTimersByTimeAsync(5550);
      pending.resolve(snapshot);
      await expect(checkout).resolves.toBe("example.org/team/repo");
      await expect(page).resolves.toMatchObject({ status: "available" });
      const stalled = inspectRepositories(ctx);
      await vi.advanceTimersByTimeAsync(INSPECTION_READ_TIMEOUT_MS);
      const timeout = await stalled;
      expect(timeout).toMatchObject({
        status: "unverifiable",
        diagnostic: "timeout",
        items: [{ role: "root", diagnostic: "timeout" }],
      });
      expect(calls).toHaveLength(3);
      expect(
        (await inspectRepositories({ ...ctx, cursor: timeout.nextCursor! })).items,
      ).toMatchObject([{ workspaceRoot: "/later" }]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses only native associations and omits remote credentials", () => {
    expect(repositoryAssociation(project)).toEqual({
      status: "available",
      source: "project_shell",
      repository: "team/repo",
      canonicalKey: "example.org/team/repo",
      provider: "github",
    });
    expect(repositoryAssociation({ ...project, repositoryIdentity: null })).toEqual({
      status: "unverifiable",
    });
    expect(
      repositoryAssociation({
        ...project,
        repositoryIdentity: {
          displayName: "https://secret@example.org",
          canonicalKey: "https://secret@example.org",
        },
      }),
    ).toEqual({ status: "unverifiable" });
    expect(
      repositoryAssociation({ ...project, repositoryIdentity: { owner: "org", name: "sub" } }),
    ).toMatchObject({ repository: "org/sub" });
  });

  it("only reports no association after a checkout confirms that there is no primary remote", async () => {
    const cold = { ...project, repositoryIdentity: null };
    const localOnly = { ...snapshot, local: { ...snapshot.local, hasPrimaryRemote: false } };
    const { ctx } = context([snapshot, localOnly], { project: cold });
    expect((await inspectRepositories(ctx)).items).toMatchObject([
      { association: { status: "unverifiable" } },
    ]);
    expect((await inspectRepositories(ctx)).items).toMatchObject([
      { association: { status: "not_associated" } },
    ]);
  });

  it("uses passive first snapshots at member roots and tracked folders, never refreshes or emits file names", async () => {
    const { ctx, calls } = context([snapshot, snapshot], {
      limit: 1,
      project: { ...project, trackedFolders: [{ path: "/other" }, { path: "/workspace" }] },
    });
    const result = await inspectRepositories(ctx);
    expect(result.items).toMatchObject([
      {
        workspaceRoot: "/workspace",
        branch: "feature",
        hasWorkingTreeChanges: true,
        changedFileCount: 4,
        association: { repository: "team/repo" },
        remote: { source: "cached", aheadCount: 2 },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(result.nextCursor).toBeDefined();
    const next = await inspectRepositories({ ...ctx, cursor: result.nextCursor! });
    expect(next.items).toMatchObject([
      { workspaceRoot: "/other", association: { status: "unverifiable" } },
    ]);
    expect(next.nextCursor).toBeUndefined();
    expect(
      (await inspectRepositories({ ...ctx, cursor: result.nextCursor!, project })).status,
    ).toBe("unverifiable");
    expect(calls).toEqual(
      ["/workspace", "/other"].map((cwd) => [
        WS_METHODS.subscribeVcsStatus,
        { cwd, includeRemote: false, omitWorkingTreeFiles: true },
        { stream: true, firstChunkOnly: true },
      ]),
    );
  });

  it("distinguishes a missing checkout from an invalid snapshot and a contradictory association", async () => {
    const missing = { ...snapshot, local: { ...snapshot.local, isRepo: false } };
    const { ctx } = context([missing, missing, { _tag: "snapshot" }]);
    expect(
      (await inspectRepositories({ ...ctx, project: { ...project, repositoryIdentity: null } }))
        .status,
    ).toBe("absent");
    expect(await inspectRepositories(ctx)).toMatchObject({
      status: "unverifiable",
      diagnostic: "association_unknown",
    });
    expect(await inspectRepositories(ctx)).toMatchObject({
      status: "unverifiable",
      diagnostic: "invalid_snapshot",
    });
  });

  it("matches Windows drive roots across separator orientations for root and nested projects while preserving raw paths", async () => {
    const forwardRoot = "C:/GitHub/synthetic/.build/demo repo";
    const backwardRoot = "C:\\GitHub\\synthetic\\.build\\demo repo";
    const mixedRoot = "C:/GitHub\\synthetic/.build\\demo repo";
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
    const projectRoots = [
      backwardRoot,
      `${backwardRoot}\\packages\\client`,
      `${forwardRoot}/packages/client`,
    ];
    const matchingPairs: ReadonlyArray<
      readonly [shellRoot: string | undefined, treeRoot: string | undefined]
    > = [
      [forwardRoot, backwardRoot],
      [backwardRoot, forwardRoot],
      [forwardRoot, forwardRoot],
      [backwardRoot, backwardRoot],
      [mixedRoot, backwardRoot],
      [forwardRoot, mixedRoot],
      ["C:/", "C:\\"],
      ["C:\\", "C:/"],
      ["c:/GitHub/demo", "c:\\GitHub\\demo"],
      [forwardRoot, undefined],
      [undefined, backwardRoot],
    ];

    for (const workspaceRoot of projectRoots) {
      for (const [shellRoot, treeRoot] of matchingPairs) {
        const winProject = {
          name: "Windows demo",
          workspaceRoot,
          repositoryIdentity:
            shellRoot === undefined
              ? {
                  displayName: winIdentity.displayName,
                  canonicalKey: winIdentity.canonicalKey,
                  provider: winIdentity.provider,
                  owner: winIdentity.owner,
                  name: winIdentity.name,
                  locator: winIdentity.locator,
                }
              : { ...winIdentity, rootPath: shellRoot },
        };
        const workingTree =
          treeRoot === undefined
            ? { files: [], fileCount: 0, insertions: 0, deletions: 0 }
            : { ...snapshot.local.workingTree, rootPath: treeRoot };
        const winSnapshot = { ...snapshot, local: { ...snapshot.local, workingTree } };
        const { ctx, calls } = context([winSnapshot], { project: winProject });
        const page = await inspectRepositories(ctx);

        expect(repositoryAssociation(winProject)).toEqual({
          status: "available",
          source: "project_shell",
          repository: "echo-synthetic/demo",
          canonicalKey: "github.com/echo-synthetic/demo",
          provider: "github",
        });
        expect(page.status).toBe("available");
        expect(page.items).toMatchObject([
          {
            workspaceRoot,
            role: "root",
            status: "available",
            repositoryRoot: treeRoot ?? null,
            association: {
              status: "available",
              source: "project_shell",
              repository: "echo-synthetic/demo",
              canonicalKey: "github.com/echo-synthetic/demo",
              provider: "github",
            },
          },
        ]);
        expect(calls).toEqual([
          [
            WS_METHODS.subscribeVcsStatus,
            { cwd: workspaceRoot, includeRemote: false, omitWorkingTreeFiles: true },
            { stream: true, firstChunkOnly: true },
          ],
        ]);
        expect(JSON.stringify(page)).not.toContain("https://");
        expect(JSON.stringify(page)).not.toContain("secret");
      }
    }
  });

  it("preserves case, POSIX literal backslashes and canonical boundaries without false root conflation", async () => {
    const forwardRoot = "C:/GitHub/Synthetic/Demo Repo";
    const backwardRoot = "C:\\GitHub\\Synthetic\\Demo Repo";
    const winIdentity = {
      displayName: "echo-synthetic/demo",
      canonicalKey: "github.com/echo-synthetic/demo",
      provider: "github",
      rootPath: forwardRoot,
    };

    const rejectedPairs: ReadonlyArray<
      readonly [label: string, shellRoot: string, treeRoot: string, workspaceRoot?: string]
    > = [
      ["lowercase all segments", forwardRoot, backwardRoot.toLowerCase()],
      ["single segment case change", forwardRoot, "C:\\GitHub\\Synthetic\\demo Repo"],
      ["drive letter case change", forwardRoot, `c:${backwardRoot.slice(2)}`],
      ["bare drive case change", "C:/", "c:\\"],
      ["different drive", forwardRoot, `Z:${backwardRoot.slice(2)}`],
      ["different bare drive", "C:/", "D:\\"],
      ["different sibling checkout", forwardRoot, `${backwardRoot}-other`],
      ["parent shell vs nested child tree", forwardRoot, `${backwardRoot}\\packages\\client`],
      ["nested child shell vs parent tree", `${forwardRoot}/packages/client`, backwardRoot],
      ["trailing forward slash", forwardRoot, `${forwardRoot}/`],
      ["trailing backslash", forwardRoot, `${backwardRoot}\\`],
      ["both trailing separators", `${forwardRoot}/`, `${backwardRoot}\\`],
      ["double bare drive forward", "C:/", "C://"],
      ["double bare drive backward", "C:\\", "C:\\\\"],
      ["duplicate forward separator", "C:/GitHub//Synthetic/Demo Repo", backwardRoot],
      [
        "duplicate separators on both",
        "C:/GitHub//Synthetic/Demo Repo",
        "C:\\GitHub\\\\Synthetic\\Demo Repo",
      ],
      ["dot segment vs canonical", "C:/GitHub/./Synthetic/Demo Repo", backwardRoot],
      [
        "dot segment on both",
        "C:/GitHub/./Synthetic/Demo Repo",
        "C:\\GitHub\\.\\Synthetic\\Demo Repo",
      ],
      ["parent traversal vs canonical", "C:/GitHub/other/../Synthetic/Demo Repo", backwardRoot],
      [
        "parent traversal on both",
        "C:/GitHub/other/../Synthetic/Demo Repo",
        "C:\\GitHub\\other\\..\\Synthetic\\Demo Repo",
      ],
      ["UNC forward vs backward", "//server/share/team", "\\\\server\\share\\team"],
      ["extended-length prefix", "\\\\?\\C:\\GitHub\\Synthetic\\Demo Repo", forwardRoot],
      ["device prefix", "\\\\.\\C:\\GitHub\\Synthetic\\Demo Repo", forwardRoot],
      ["drive-relative path", "C:GitHub/Demo", "C:GitHub\\Demo"],
      ["relative path", "GitHub/Demo", "GitHub\\Demo"],
      ["POSIX literal backslash", "/tmp/demo\\repo", "/tmp/demo/repo", "/tmp/demo\\repo"],
      ["POSIX path starting with /C:", "/C:/GitHub/Demo", "/C:\\GitHub\\Demo", "/C:/GitHub/Demo"],
      ["MSYS path vs Windows drive", "/c/GitHub/Demo", "C:\\GitHub\\Demo", "/c/GitHub/Demo"],
      ["alternate data stream colon", "C:/GitHub/demo:ads", "C:\\GitHub\\demo:ads"],
      ["control char NUL", "C:/GitHub/demo\0x", "C:\\GitHub\\demo\0x"],
      ["control char newline", "C:/GitHub/demo\nx", "C:\\GitHub\\demo\nx"],
    ];

    for (const defaultWorkspace of [backwardRoot, `${backwardRoot}\\packages\\client`]) {
      for (const [label, shellRoot, treeRoot, customWorkspace] of rejectedPairs) {
        const workspaceRoot = customWorkspace ?? defaultWorkspace;
        const winProject = {
          name: label,
          workspaceRoot,
          repositoryIdentity: { ...winIdentity, rootPath: shellRoot },
        };
        const winSnapshot = {
          ...snapshot,
          local: {
            ...snapshot.local,
            workingTree: { ...snapshot.local.workingTree, rootPath: treeRoot },
          },
        };
        const { ctx } = context([winSnapshot], { project: winProject });
        const page = await inspectRepositories(ctx);
        expect(page.status, label).toBe("available");
        expect(page.items, label).toMatchObject([
          {
            workspaceRoot,
            status: "available",
            repositoryRoot: treeRoot,
            association: { status: "unverifiable" },
          },
        ]);
      }
    }

    // Exact identical POSIX literal backslash and identical UNC paths still match.
    for (const identicalRoot of ["/tmp/demo\\repo", "\\\\server\\share\\team"]) {
      const exactProject = {
        name: "Exact non-drive root",
        workspaceRoot: identicalRoot,
        repositoryIdentity: { ...winIdentity, rootPath: identicalRoot },
      };
      const exactSnapshot = {
        ...snapshot,
        local: {
          ...snapshot.local,
          workingTree: { ...snapshot.local.workingTree, rootPath: identicalRoot },
        },
      };
      const { ctx } = context([exactSnapshot], { project: exactProject });
      expect((await inspectRepositories(ctx)).items).toMatchObject([
        {
          workspaceRoot: identicalRoot,
          repositoryRoot: identicalRoot,
          association: {
            status: "available",
            canonicalKey: "github.com/echo-synthetic/demo",
          },
        },
      ]);
    }
  });

  it("preserves cold-cache, stale-identity and tracked-folder boundaries on Windows root and nested projects", async () => {
    const forwardRoot = "C:/GitHub/synthetic/demo repo";
    const backwardRoot = "C:\\GitHub\\synthetic\\demo repo";
    const winIdentity = {
      displayName: "echo-synthetic/demo",
      canonicalKey: "github.com/echo-synthetic/demo",
      provider: "github",
      rootPath: forwardRoot,
    };
    const withTree = (treeRoot: string, overrides: Record<string, unknown> = {}) => ({
      ...snapshot,
      local: {
        ...snapshot.local,
        workingTree: { ...snapshot.local.workingTree, rootPath: treeRoot },
        ...overrides,
      },
    });

    for (const workspaceRoot of [backwardRoot, `${backwardRoot}\\packages\\client`]) {
      const baseProject = {
        name: "Windows boundary check",
        workspaceRoot,
        repositoryIdentity: winIdentity,
      };
      // Cold identity + primary remote stays unverifiable.
      const coldRemote = context([withTree(backwardRoot)], {
        project: { ...baseProject, repositoryIdentity: null },
      });
      expect(repositoryAssociation(coldRemote.ctx.project)).toEqual({ status: "unverifiable" });
      expect((await inspectRepositories(coldRemote.ctx)).items).toMatchObject([
        { status: "available", association: { status: "unverifiable" } },
      ]);

      // Cold identity + no primary remote confirms not_associated.
      const coldNoRemote = context([withTree(backwardRoot, { hasPrimaryRemote: false })], {
        project: { ...baseProject, repositoryIdentity: null },
      });
      expect((await inspectRepositories(coldNoRemote.ctx)).items).toMatchObject([
        { status: "available", association: { status: "not_associated" } },
      ]);

      // Stale identity + no primary remote stays unverifiable even when Windows roots match.
      const staleNoRemote = context([withTree(backwardRoot, { hasPrimaryRemote: false })], {
        project: baseProject,
      });
      expect((await inspectRepositories(staleNoRemote.ctx)).items).toMatchObject([
        { status: "available", association: { status: "unverifiable" } },
      ]);

      // Non-repo checkout: cold -> absent, stale identity -> unverifiable.
      const coldMissing = context([withTree(backwardRoot, { isRepo: false })], {
        project: { ...baseProject, repositoryIdentity: null },
      });
      expect((await inspectRepositories(coldMissing.ctx)).status).toBe("absent");
      const staleMissing = context([withTree(backwardRoot, { isRepo: false })], {
        project: baseProject,
      });
      expect((await inspectRepositories(staleMissing.ctx)).status).toBe("unverifiable");

      // Tracked folders never borrow project.repositoryIdentity, even when they report the same
      // repository root or match workspaceRoot with swapped separators.
      const trackedPaths = [
        `${workspaceRoot}-folder`,
        `${backwardRoot}\\packages\\shared`,
        workspaceRoot.replaceAll("\\", "/"),
      ];
      const trackedProject = {
        ...baseProject,
        trackedFolders: trackedPaths.map((path) => ({ path })),
      };
      const tracked = context(
        [
          withTree(backwardRoot),
          withTree(forwardRoot),
          withTree(backwardRoot),
          withTree(backwardRoot, { hasPrimaryRemote: false }),
        ],
        { project: trackedProject },
      );
      const page = await inspectRepositories(tracked.ctx);
      expect(page.status).toBe("available");
      expect(page.items).toMatchObject([
        {
          workspaceRoot,
          role: "root",
          repositoryRoot: backwardRoot,
          association: {
            status: "available",
            canonicalKey: "github.com/echo-synthetic/demo",
          },
        },
        {
          workspaceRoot: trackedPaths[0],
          role: "tracked_folder",
          repositoryRoot: forwardRoot,
          association: { status: "unverifiable" },
        },
        {
          workspaceRoot: trackedPaths[1],
          role: "tracked_folder",
          repositoryRoot: backwardRoot,
          association: { status: "unverifiable" },
        },
        {
          workspaceRoot: trackedPaths[2],
          role: "tracked_folder",
          repositoryRoot: backwardRoot,
          association: { status: "not_associated" },
        },
      ]);
      expect(tracked.calls.map((call) => (call as [string, { cwd: string }])[1].cwd)).toEqual([
        workspaceRoot,
        ...trackedPaths,
      ]);
    }
  });
});

describe("Pull request inventory", () => {
  it("pages a multi-repository result without exposing or trusting native cursor values", async () => {
    const cursors = { "example.org team/repo": "secret" };
    const batch = {
      ...list,
      entries: [first, { ...first, repository: "team/other" }],
      truncated: true,
      nextCursors: cursors,
    };
    const { ctx, calls } = context(
      [batch, batch, { ...list, entries: [{ ...first, number: 4 }] }],
      {
        limit: 1,
        project: { ...project, trackedFolders: [{ path: "/other" }] },
      },
    );
    const page = await inspectPullRequests(ctx);
    expect(page.items).toMatchObject([
      {
        number: 5,
        host: "example.org",
        repository: "team/repo",
        state: "closed",
        checksState: "pending",
        reviewDecision: "changes-requested",
        headShaStatus: "detail_required",
      },
    ]);
    expect(JSON.stringify(page)).not.toContain("secret");
    expect(page.nextCursor).toBeDefined();
    expect(
      (await inspectPullRequests({ ...ctx, spaceId: "other" as SpaceId, cursor: page.nextCursor! }))
        .status,
    ).toBe("unverifiable");
    expect((await inspectPullRequests({ ...ctx, cursor: "forged" })).status).toBe("unverifiable");
    const page2 = await inspectPullRequests({ ...ctx, cursor: page.nextCursor! });
    expect(page2.items).toMatchObject([{ repository: "team/other" }]);
    expect(page2.nextCursor).toBeDefined();
    const page3 = await inspectPullRequests({ ...ctx, cursor: page2.nextCursor! });
    expect(page3.items).toMatchObject([{ number: 4 }]);
    expect(page3.nextCursor).toBeUndefined();
    const input = { projectId, state: "all", involvement: "all", limit: 1 };
    expect(calls).toEqual(
      [input, input, { ...input, cursors }].map((p) => [WS_METHODS.pullRequestsList, p, undefined]),
    );
  });

  it("refuses to continue an offset into a changed multi-repository page", async () => {
    const batch = { ...list, entries: [first, { ...first, number: 2 }] };
    const { ctx } = context([batch, list], { limit: 1 });
    const page = await inspectPullRequests(ctx);
    expect((await inspectPullRequests({ ...ctx, cursor: page.nextCursor! })).status).toBe(
      "unverifiable",
    );
  });

  it("pins continuation to the forge even when two remotes have identical repository and PR names", async () => {
    const batch = { ...list, entries: [first, { ...first, host: "second.example.org" }] };
    const { ctx } = context([batch, { ...batch, entries: [...batch.entries].reverse() }], {
      limit: 1,
      project: { ...project, trackedFolders: [{ path: "/other" }] },
    });
    const page = await inspectPullRequests(ctx);
    expect(page.nextCursor).toBeDefined();
    expect((await inspectPullRequests({ ...ctx, cursor: page.nextCursor! })).status).toBe(
      "unverifiable",
    );
  });

  it("requires a host for tracked repositories, checks both URL authorities, and never forwards the host", async () => {
    const { ctx, calls } = context(
      [
        summary,
        summary,
        { ...detail, url: "https://other.example.org/team/repo/pull/5" },
        summary,
        detail,
      ],
      {
        project: { ...project, trackedFolders: [{ path: "/other" }] },
        repository: "team/repo",
        pullRequestNumber: 5,
      },
    );
    expect((await inspectPullRequests(ctx)).status).toBe("unverifiable");
    expect(calls).toHaveLength(0);
    expect((await inspectPullRequests({ ...ctx, host: "other.example.org" })).status).toBe(
      "unverifiable",
    );
    expect(calls).toHaveLength(1);
    expect((await inspectPullRequests({ ...ctx, host: "example.org" })).status).toBe(
      "unverifiable",
    );
    const valid = await inspectPullRequests({ ...ctx, host: "example.org" });
    expect(valid.items).toMatchObject([{ host: "example.org" }]);
    expect(JSON.stringify(calls)).not.toContain("host");
    expect(JSON.stringify(valid)).not.toContain("secret");
  });

  it("never exposes a credential-bearing host or accepts another authority as the default project", async () => {
    const { ctx } = context([
      { ...list, entries: [{ ...first, host: "user:secret@example.org" }] },
      { ...summary, url: "https://other.example.org/team/repo/pull/5" },
    ]);
    expect(await inspectPullRequests(ctx)).toMatchObject({ status: "unverifiable", items: [] });
    expect(await inspectPullRequests({ ...ctx, pullRequestNumber: 5 })).toMatchObject({
      status: "unverifiable",
      items: [],
    });
  });

  it("returns an explicit partial result on provider failure, never an empty success for an unreadable project", async () => {
    const error = { projectId, reason: "forbidden", message: "secret" };
    const { ctx } = context([
      { ...list, errors: [error] },
      { ...list, entries: [], errors: [error] },
      { ...list, entries: [], providers: [{ configured: false }] },
      { ...list, entries: [] },
      { ...list, entries: [], providers: [] },
    ]);
    const partial = await inspectPullRequests(ctx);
    expect(partial.reason).toMatch(/partial/i);
    expect(JSON.stringify(partial)).not.toContain("secret");
    expect((await inspectPullRequests(ctx)).status).toBe("inaccessible");
    expect((await inspectPullRequests(ctx)).status).toBe("unverifiable");
    expect((await inspectPullRequests(ctx)).status).toBe("absent");
    expect(
      (await inspectPullRequests({ ...ctx, project: { ...project, repositoryIdentity: null } }))
        .status,
    ).toBe("unverifiable");
  });

  it("rejects foreign, incomplete or unrecognized rows and refuses a different repository", async () => {
    const { ctx, calls } = context([
      { ...list, entries: [{ ...first, projectId: "outside" }] },
      { ...list, entries: [{ ...first, repository: "other/repo" }] },
      { ...list, entries: [{ ...first, state: null }] },
      { entries: [] },
    ]);
    for (let index = 0; index < 4; index++)
      expect(await inspectPullRequests(ctx)).toMatchObject({ status: "unverifiable", items: [] });
    expect(
      (await inspectPullRequests({ ...ctx, repository: "outside/repo", pullRequestNumber: 5 }))
        .status,
    ).toBe("unverifiable");
    expect(calls).toHaveLength(4);
  });

  it("does not expose explicitly private changes across Spaces sharing a Project", async () => {
    const { ctx } = context(
      [
        { ...list, entries: [{ ...first, visibility: "private" }] },
        summary,
        { ...detail, visibility: "private" },
      ],
      { shared: true },
    );
    expect(await inspectPullRequests(ctx)).toMatchObject({ status: "inaccessible", items: [] });
    expect(await inspectPullRequests({ ...ctx, pullRequestNumber: 5 })).toMatchObject({
      status: "inaccessible",
      items: [],
    });
  });

  it("requires explicit visibility on hosts that can hide PRs within a shared repository", async () => {
    const source = { ...first, provider: "tanstack-source", title: "hidden title" };
    const { ctx } = context(
      [
        {
          ...list,
          entries: [source, first, { ...source, visibility: "public", title: "shareable" }],
        },
        { ...summary, provider: source.provider },
        { ...detail, provider: source.provider },
      ],
      { shared: true },
    );
    const page = await inspectPullRequests(ctx);
    expect(page.items).toMatchObject([{ provider: "github" }, { title: "shareable" }]);
    expect(JSON.stringify(page)).not.toContain("hidden title");
    expect(await inspectPullRequests({ ...ctx, pullRequestNumber: 5 })).toMatchObject({
      status: "inaccessible",
      items: [],
    });
  });

  it("can resolve an explicit repository using T3 when shell enrichment is still pending", async () => {
    const { ctx, calls } = context([summary, detail], {
      project: { ...project, repositoryIdentity: null },
      pullRequestNumber: 5,
    });
    expect((await inspectPullRequests(ctx)).status).toBe("unverifiable");
    expect(calls).toHaveLength(0);
    expect((await inspectPullRequests({ ...ctx, repository: "team/repo" })).status).toBe(
      "available",
    );
  });

  it("uses only hostless verified refs, separates placeholders and pages checks without PR bodies or identities", async () => {
    const { ctx, calls } = context([summary, detail, summary, detail], {
      limit: 1,
      pullRequestNumber: 5,
    });
    const page = await inspectPullRequests(ctx);
    expect(page.items).toMatchObject([
      {
        headSha: summary.headSha,
        state: "closed",
        reviewDecision: "changes-requested",
        reviewerCount: 1,
        checksIncomplete: true,
        listedCheckCount: 2,
        checks: [{ name: "Lint", status: "success", required: true }],
      },
    ]);
    expect(JSON.stringify(page)).not.toContain("secret");
    expect(page.nextCursor).toBeDefined();
    const next = await inspectPullRequests({ ...ctx, cursor: page.nextCursor! });
    expect(next.items).toMatchObject([{ checks: [{ name: "Test", status: "pending" }] }]);
    expect(next.nextCursor).toBeUndefined();
    const ref = { projectId, repository: "team/repo", number: 5, allowStale: false };
    const pair = [
      [WS_METHODS.pullRequestsSummary, ref, undefined],
      [WS_METHODS.pullRequestsDetail, ref, undefined],
    ];
    expect(calls).toEqual([...pair, ...pair]);
  });

  it("never stitches evidence from a changed head or a different project into a verified PR", async () => {
    const { ctx } = context(
      [
        summary,
        { ...detail, headSha: "b".repeat(40) },
        summary,
        { ...detail, projectId: "outside" },
        summary,
        { ...detail, workspaceRoot: "/outside" },
        { ...summary, repository: "other/repo" },
      ],
      { pullRequestNumber: 5 },
    );
    for (let index = 0; index < 4; index++)
      expect(await inspectPullRequests(ctx)).toMatchObject({ status: "unverifiable", items: [] });
  });

  it("does not imply a known head SHA when the host omits it", async () => {
    const { ctx } = context(
      [first, { ...first, workspaceRoot: project.workspaceRoot, checks: [], reviewers: [] }],
      { pullRequestNumber: 5 },
    );
    expect((await inspectPullRequests(ctx)).items).toMatchObject([
      { headShaStatus: "unverifiable", headSha: null },
    ]);
  });

  it("distinguishes typed not-found and authorization errors from unclassified transport failures", async () => {
    const rpcError = (reason: string) =>
      new Error("secret", {
        cause: [{ failure: { _tag: "PullRequestUnavailableError", reason } }],
      });
    const offline = new Error("not-found");
    const { ctx } = context(
      [
        new Error("secret", {
          cause: [{ error: { _tag: "PullRequestOperationError", reason: "not-found" } }],
        }),
        rpcError("cli-unauthenticated"),
        rpcError("cli-missing"),
        rpcError("repository-without-project"),
        new Error("secret", {
          cause: {
            _tag: "PullRequestOperationError",
            cause: { _tag: "PullRequestProviderError", reason: "forbidden" },
          },
        }),
        offline,
      ],
      { pullRequestNumber: 5 },
    );
    for (const status of [
      "absent",
      "inaccessible",
      "unverifiable",
      "not_associated",
      "inaccessible",
    ]) {
      const result = await inspectPullRequests(ctx);
      expect(result.status).toBe(status);
      expect(JSON.stringify(result)).not.toContain("secret");
    }
    await expect(inspectPullRequests(ctx)).rejects.toBe(offline);
  });

  it("distinguishes a concealed GitHub repository from a verified missing PR", async () => {
    const miss = (details: Record<string, unknown>) =>
      new Error("secret", {
        cause: [
          {
            failure: {
              _tag: "PullRequestOperationError",
              operation: "summary",
              reason: "not-found",
              cause: {
                _tag: "PullRequestProviderError",
                provider: "github",
                reason: "not-found",
                ...details,
              },
            },
          },
        ],
      });
    const { ctx } = context(
      [
        miss({ accessHint: "secret account" }),
        miss({ cause: { _tag: "GitHubApiNotFoundError", account: "secret" } }),
        miss({ cause: { _tag: "GitHubApiNotFoundError", repositoryVisible: true } }),
      ],
      { pullRequestNumber: first.number },
    );
    for (const status of ["unverifiable", "unverifiable", "absent"]) {
      const result = await inspectPullRequests(ctx);
      expect(result).toMatchObject({ status, items: [] });
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });

  it("does not claim a missing PR on a specific forge after a hostless multi-checkout miss", async () => {
    const miss = new Error("secret", {
      cause: { _tag: "PullRequestOperationError", reason: "not-found", operation: "summary" },
    });
    const { ctx } = context([miss, miss], {
      host: first.host,
      repository: first.repository,
      pullRequestNumber: first.number,
    });
    expect((await inspectPullRequests(ctx)).status).toBe("absent");
    const multi = { ...project, trackedFolders: [{ path: "/other" }] };
    expect((await inspectPullRequests({ ...ctx, project: multi })).status).toBe("unverifiable");
  });

  it("bounds escaped provider content and still gives a continuation", async () => {
    const oversized = { ...first, title: "💬".repeat(20_000) };
    const { ctx } = context(
      [
        {
          ...list,
          entries: Array.from({ length: 25 }, (_, i) => ({ ...oversized, number: i + 1 })),
        },
      ],
      { limit: 25 },
    );
    const page = await inspectPullRequests(ctx);
    expect(page.status).toBe("available");
    expect(page.nextCursor).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(17_000);
  });

  it("keeps pull-request detail workspaceRoot checks strict on Windows root and nested projects", async () => {
    const forwardRoot = "C:/GitHub/synthetic/demo repo";
    const backwardRoot = "C:\\GitHub\\synthetic\\demo repo";
    for (const workspaceRoot of [backwardRoot, `${backwardRoot}\\packages\\client`]) {
      const winProject = {
        ...project,
        workspaceRoot,
        repositoryIdentity: {
          ...project.repositoryIdentity,
          rootPath: forwardRoot,
        },
      };
      const { ctx } = context(
        [
          summary,
          { ...detail, workspaceRoot },
          summary,
          { ...detail, workspaceRoot: workspaceRoot.replaceAll("\\", "/") },
          summary,
          { ...detail, workspaceRoot: `${workspaceRoot}-other` },
        ],
        { project: winProject, pullRequestNumber: first.number },
      );
      expect((await inspectPullRequests(ctx)).status).toBe("available");
      expect((await inspectPullRequests(ctx)).status).toBe("unverifiable");
      expect((await inspectPullRequests(ctx)).status).toBe("unverifiable");
    }
  });
});
