import type { EnvironmentId, ProjectId, SpaceId, ThreadId } from "@echo/contracts";
import { AuthSourceControlWriteScope } from "@t3tools/contracts";
import {
  classifyInspectionError,
  inspectionDiagnostic,
  inspectMember,
  inspectFileSource,
  inspectFileAccess,
  type ProjectTarget,
} from "../inspection/access.ts";
import { inspectScheduledTasks } from "../inspection/scheduledTasks.ts";
import {
  inspectRepositories,
  inspectPullRequests,
  repositoryAssociation,
} from "../inspection/repositories.ts";
import {
  isInspectionError,
  InspectionError,
  type InspectionContext,
  type InspectionPage,
  type InspectionSource,
} from "../inspection/types.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import { nowIso } from "../time.ts";
import { recordInspectionFailure } from "../inspection/recentFailure.ts";
import { jsonUtf8ByteLength, sliceUtf16Safe, MAX_MCP_RESULT_BYTES } from "./mcpResponseBudget.ts";
import {
  requireSpaceScope,
  requireString,
  type ToolCall,
  type ToolHandlers,
  type ToolServices,
} from "./tools.ts";
import { TOOL_INPUT_SCHEMAS } from "./toolCatalog.ts";

type InspectionTool =
  | "echo_list_projects"
  | "echo_inspect_access"
  | "echo_list_repositories"
  | "echo_list_pull_requests"
  | "echo_list_scheduled_tasks"
  | "echo_read_file";

function failure(error: unknown): InspectionPage {
  const safe = classifyInspectionError(error);
  return {
    status: safe.status,
    reason: safe.message,
    diagnostic: inspectionDiagnostic(safe),
    items: [],
  };
}

function validate(name: InspectionTool, args: ToolCall["args"]) {
  const schema = TOOL_INPUT_SCHEMAS[name];
  for (const key of schema.required ?? []) requireString(args, key);
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error("Unsupported inspection argument.");
    if (key === "limit" || key === "pullRequestNumber") {
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 1 ||
        (key === "limit" && value > 20)
      )
        throw new Error("Invalid inspection limit or PR number.");
    } else if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > (key === "cursor" ? 4096 : 1024)
    ) {
      throw new Error("Invalid inspection argument.");
    }
  }
  if (
    (args.repository !== undefined || args.host !== undefined) &&
    args.pullRequestNumber === undefined
  )
    throw new Error("Specify a PR number for a repository lookup.");
}

function offsetFor(cursor: string | undefined, fingerprint: string, length: number) {
  if (cursor === undefined) return 0;
  const offset = Number(cursor.split(".")[0]);
  if (
    !Number.isSafeInteger(offset) ||
    offset <= 0 ||
    offset >= length ||
    cursor !== offset + "." + fingerprint
  )
    throw InspectionError.fromStatus(
      "unverifiable",
      "This page is stale or invalid. Restart without a cursor.",
    );
  return offset;
}

function sharedProject(
  { store }: ToolServices,
  { spaceId, environmentId, projectId }: ProjectTarget,
) {
  return store
    .listSpaceProjects()
    .some(
      (member) =>
        member.spaceId !== spaceId &&
        member.project.environmentId === environmentId &&
        member.project.projectId === projectId,
    );
}

async function listProjects(
  deps: ToolServices,
  spaceId: SpaceId,
  args: ToolCall["args"],
  guards: Array<() => void>,
): Promise<InspectionPage> {
  const { store, gateway } = deps;
  const members = () =>
    store
      .listSpaceProjects(spaceId)
      .filter(
        ({ project }) =>
          (args.environmentId === undefined || project.environmentId === args.environmentId) &&
          (args.projectId === undefined || project.projectId === args.projectId),
      );
  const rows = members();
  if (!rows.length)
    return {
      status: args.environmentId || args.projectId ? "not_associated" : "absent",
      items: [],
    };
  const fingerprint = sha256Hex(JSON.stringify(rows));
  guards.push(() => {
    if (sha256Hex(JSON.stringify(members())) !== fingerprint)
      throw InspectionError.fromStatus(
        "unverifiable",
        "Project membership changed. Restart the inspection.",
      );
  });
  const start = offsetFor(args.cursor as string | undefined, fingerprint, rows.length);
  const request = {};
  const targets = rows.slice(start, start + Number(args.limit ?? 10));
  const projected = await Promise.all(
    targets.map(async ({ project }) => {
      const { environmentId } = project;
      const env = store.fleet.getEnvironment(environmentId);
      const target = { spaceId, ...project };
      const member = {
        ...project,
        role: "member",
        shared: sharedProject(deps, target),
        environment: env
          ? { name: redactCredentials(env.name), role: env.role, connection: env.status }
          : null,
      };
      try {
        const source = await inspectMember(store, gateway, target, request);
        guards.push(() => source.ensureCurrent());
        return {
          ...member,
          status: "available",
          name: redactCredentials(source.project.name),
          workspaceRoot: source.project.workspaceRoot,
          repository: repositoryAssociation(source.project),
        };
      } catch (error) {
        const { status, reason, diagnostic } = failure(error);
        return { ...member, status, reason, diagnostic };
      }
    }),
  );
  const items = [];
  let size = 0;
  for (const project of projected) {
    const bytes = jsonUtf8ByteLength(project) + 1;
    if (bytes > 15_000) {
      const small = {
        environmentId: project.environmentId,
        projectId: project.projectId,
        status: "unverifiable",
        reason: "The Project record exceeds the page limit.",
      };
      if (size + jsonUtf8ByteLength(small) > 15_000) break;
      items.push(small);
      break;
    }
    if (size + bytes > 15_000) break;
    size += bytes;
    items.push(project);
  }
  const next = start + items.length;
  return {
    status: "available",
    items,
    ...(next < rows.length && { nextCursor: next + "." + fingerprint }),
  };
}

function permissions(
  deps: ToolServices,
  target: ProjectTarget,
  source: InspectionSource | InspectionError,
  args: ToolCall["args"],
  guards: Array<() => void>,
): InspectionPage {
  const relativePath = args.relativePath as string | undefined;
  const { grant, policy, explicit, machine, orchestrator } = inspectFileAccess(
    deps.store,
    target,
    source,
    relativePath,
  );
  const project = isInspectionError(source)
    ? { status: source.status, reason: source.message, diagnostic: inspectionDiagnostic(source) }
    : { status: "available" };
  const approved = orchestrator.status === "available";
  const environment = deps.store.fleet.getEnvironment(target.environmentId);
  guards.push(() => {
    const current = deps.store.getFileAccess(
      target.spaceId,
      target.environmentId,
      target.projectId,
    );
    if (
      !deps.store.hasSpaceProject(target.spaceId, target.environmentId, target.projectId) ||
      (current?.revision ?? null) !== (grant?.revision ?? null) ||
      (current?.workspaceRoot ?? null) !== (grant?.workspaceRoot ?? null) ||
      (current?.projectCreatedAt ?? null) !== (grant?.projectCreatedAt ?? null) ||
      current?.explicit !== grant?.explicit
    )
      throw InspectionError.fromStatus(
        "inaccessible",
        "File access changed during this inspection.",
      );
  });
  const all = approved && !relativePath ? policy.locations : [];
  const fingerprint = sha256Hex(JSON.stringify([target, grant?.revision ?? null, relativePath]));
  const start = offsetFor(args.cursor as string | undefined, fingerprint, all.length);
  const locations = all.slice(start, start + Number(args.limit ?? 10));
  while (jsonUtf8ByteLength(locations) > 12_000) locations.pop();
  const next = start + locations.length;
  return {
    status: "available",
    ...(next < all.length && { nextCursor: next + "." + fingerprint }),
    items: [
      {
        user: {
          status: "unverifiable",
          reason:
            "This provider turn has no authenticated human identity. Check your session in Space settings → Projects → File access.",
        },
        machine,
        project,
        remoteWrite:
          environment?.role === "worker" &&
          !environment.scopes.includes(AuthSourceControlWriteScope)
            ? {
                status: "inaccessible",
                reason:
                  "The machine lacks source-control:write. Ask its owner to review permissions in Environments.",
              }
            : {
                status: "unverifiable",
                reason:
                  "Reading a Project or public issue does not establish remote write rights. Ask the repository owner to confirm the account and branch permissions.",
              },
        orchestrator: {
          inspection: project.status,
          writeFiles: false,
          files: {
            ...orchestrator,
            source: explicit
              ? "Space administrator and machine read grant"
              : "Linked Project default and authorized machine",
            ...(approved && {
              wholeProject: policy.wholeProject,
              ...(!relativePath && { locations, totalLocations: all.length }),
            }),
          },
        },
      },
    ],
  };
}

async function readFile(
  deps: ToolServices,
  target: ProjectTarget,
  relativePath: string,
  cursor: string | undefined,
  guards: Array<() => void>,
): Promise<InspectionPage> {
  // An unlink and relink during the lookup must not pin the new grant to an old folder.
  const { spaceId, environmentId, projectId } = target;
  const revision = deps.store.getFileAccess(spaceId, environmentId, projectId)?.revision;
  const source = await inspectMember(deps.store, deps.gateway, target);
  guards.push(() => source.ensureCurrent());
  const access = () => inspectFileAccess(deps.store, target, source, relativePath);
  let initial = access();
  if (initial.grant?.revision !== revision)
    throw InspectionError.fromStatus("inaccessible", "File access changed during this read.");
  if (
    initial.orchestrator.status === "available" &&
    initial.grant &&
    !initial.explicit &&
    !initial.grant.workspaceRoot
  ) {
    source.ensureCurrent();
    deps.store.pinDefaultFileAccess(
      spaceId,
      environmentId,
      projectId,
      initial.grant.revision,
      source.project.workspaceRoot,
      source.createdAt,
    );
    initial = access();
  }
  const { grant, explicit, orchestrator } = initial;
  if (orchestrator.status !== "available") return { ...orchestrator, items: [] };
  if (!grant?.workspaceRoot || grant.revision !== revision)
    throw InspectionError.fromStatus("inaccessible", "File access changed during this read.");
  guards.push(() => {
    const current = access();
    if (
      current.grant?.revision !== grant.revision ||
      current.grant?.workspaceRoot !== grant.workspaceRoot ||
      current.grant?.projectCreatedAt !== grant.projectCreatedAt ||
      current.explicit !== explicit ||
      current.orchestrator.status !== "available"
    )
      throw InspectionError.fromStatus("inaccessible", "File access changed during this read.");
  });
  const raw = await source.readFile(relativePath);
  const text = redactCredentials(raw);
  const fingerprint = sha256Hex(JSON.stringify([target, grant.revision, relativePath, text]));
  const offset = offsetFor(cursor, fingerprint, text.length);
  let length = 12_000;
  let page = sliceUtf16Safe(text, offset, length);
  while (jsonUtf8ByteLength(page.slice) > 13_000) {
    length = Math.floor(length / 2);
    page = sliceUtf16Safe(text, offset, length);
  }
  return {
    status: "available",
    items: [{ relativePath, untrusted: true, redacted: text !== raw, contents: page.slice }],
    ...(page.nextOffset !== null && { nextCursor: page.nextOffset + "." + fingerprint }),
  };
}

export function createInspectionTools(deps: ToolServices) {
  const { store, gateway, threads } = deps;
  function handler(name: InspectionTool) {
    return async ({ args, binding, activeRunId }: ToolCall) => {
      const spaceId = requireSpaceScope(binding);
      validate(name, args);
      const guards: Array<() => void> = [];
      const inspect = async (): Promise<InspectionPage> => {
        if (name === "echo_list_projects") return listProjects(deps, spaceId, args, guards);
        const environmentId = requireString(args, "environmentId") as EnvironmentId;
        const projectId = requireString(args, "projectId") as ProjectId;
        const target = { spaceId, environmentId, projectId };
        if (!store.hasSpaceProject(spaceId, environmentId, projectId))
          throw InspectionError.fromStatus(
            "not_associated",
            "This Project is not linked to the Space.",
          );
        const cursor = args.cursor as string | undefined;
        if (name === "echo_read_file")
          return readFile(deps, target, requireString(args, "relativePath"), cursor, guards);
        const open = name === "echo_inspect_access" ? inspectFileSource : inspectMember;
        const source = await open(store, gateway, target).catch(classifyInspectionError);
        if (!isInspectionError(source)) guards.push(() => source.ensureCurrent());
        if (name === "echo_inspect_access") return permissions(deps, target, source, args, guards);
        if (isInspectionError(source)) throw source;
        const shared = sharedProject(deps, target);
        const checked = new Map<ThreadId, number>();
        const canReadThread = (id: string) => {
          const threadId = id as ThreadId;
          const owner = store.getThreadAssignment(environmentId, threadId);
          if (
            owner?.spaceId !== spaceId ||
            store.getManagedThread(environmentId, threadId)?.purpose === "helper"
          )
            return false;
          if (!checked.has(threadId)) checked.set(threadId, owner.revision);
          return checked.get(threadId) === owner.revision;
        };
        guards.push(() => {
          if (
            sharedProject(deps, target) !== shared ||
            [...checked.keys()].some((id) => !canReadThread(id))
          )
            throw InspectionError.fromStatus(
              "inaccessible",
              "Project or thread access changed during this inspection.",
            );
        });
        const context: InspectionContext = {
          ...target,
          project: source.project,
          rpc(...args) {
            source.ensureCurrent();
            return source.rpc(...args);
          },
          canReadThread,
          shared,
          limit: Number(args.limit ?? 10),
          readThread: async (id) => (canReadThread(id) ? source.readThread(id) : null),
          ...(cursor && { cursor }),
          ...(typeof args.repository === "string" && { repository: args.repository }),
          ...(typeof args.host === "string" && { host: args.host }),
          ...(typeof args.pullRequestNumber === "number" && {
            pullRequestNumber: args.pullRequestNumber,
          }),
        };
        switch (name) {
          case "echo_list_repositories":
            return inspectRepositories(context);
          case "echo_list_pull_requests":
            return inspectPullRequests(context);
          case "echo_list_scheduled_tasks":
            return inspectScheduledTasks(context);
        }
      };
      const projectId = args.projectId;
      const environmentId = args.environmentId;
      const metadata = {
        spaceId,
        projectId,
        environmentId,
        source: "Echo membership and native T3 projections",
        observedAt: nowIso(),
      };
      const started = performance.now();
      function recordFailure(page: InspectionPage) {
        if (name !== "echo_list_repositories") return;
        // The first failed row owns the inventory diagnostic. A continuation
        // page may contain only failed tracked folders and no root at all.
        const duration = performance.now() - started;
        for (const item of page.items) {
          if (!item || typeof item !== "object" || !("role" in item)) continue;
          const operation = item.role === "tracked_folder" ? "tracked_folder" : "repositories";
          if (page.diagnostic && "diagnostic" in item && item.diagnostic === page.diagnostic) {
            return recordInspectionFailure(store, operation, page.diagnostic, duration);
          }
          if (
            !page.diagnostic &&
            "association" in item &&
            item.association &&
            typeof item.association === "object" &&
            "status" in item.association &&
            item.association.status === "unverifiable"
          ) {
            return recordInspectionFailure(store, operation, "association_unknown", duration);
          }
        }
        if (page.diagnostic)
          recordInspectionFailure(store, "repositories", page.diagnostic, duration);
      }
      try {
        const page = await inspect();
        if (
          binding.session &&
          ((await binding.session.activeRun()) !== activeRunId ||
            threads.resolveMcpToken(binding.token) !== binding)
        )
          throw InspectionError.fromStatus(
            "inaccessible",
            "This turn ended during the inspection.",
          );
        if (store.getSpace(spaceId)?.status !== "active")
          throw InspectionError.fromStatus("inaccessible", "The Space is no longer active.");
        for (const guard of guards) guard();
        const result = { ...metadata, ...page };
        if (jsonUtf8ByteLength(result) > MAX_MCP_RESULT_BYTES)
          throw InspectionError.fromStatus(
            "unverifiable",
            "The response exceeded the inspection limit. Request fewer items.",
          );
        recordFailure(page);
        return result;
      } catch (error) {
        const page = failure(error);
        recordFailure(page);
        return { ...metadata, ...page };
      }
    };
  }
  return {
    echo_list_projects: handler("echo_list_projects"),
    echo_inspect_access: handler("echo_inspect_access"),
    echo_list_scheduled_tasks: handler("echo_list_scheduled_tasks"),
    echo_list_repositories: handler("echo_list_repositories"),
    echo_list_pull_requests: handler("echo_list_pull_requests"),
    echo_read_file: handler("echo_read_file"),
  } satisfies Partial<ToolHandlers>;
}
