import { managedThreadKey, type EchoClientState } from "@echo/client/sync";
import { selectSpaceProjects } from "@echo/client/state/spaces";
import type {
  CheckDecider,
  SpaceId,
  EnvironmentId,
  GoalCheck,
  ProjectId,
  VerifierKind,
} from "@echo/contracts";
import { internalThreadPredicate } from "../sidebar/scope";
import { internalProjectKeys, projectKey } from "../sidebar/internalProjects";
import type { useT3Projects, useT3ThreadShells } from "../t3";
import {
  type CommandFields,
  buildThreadStatusMap,
  buildVerifierConfigDraft,
} from "./GoalView.logic";

const ORCHESTRATOR_WORKSPACE_SEGMENT = /(?:^|[\\/])(?:orchestrators|widget-builders)(?:[\\/]|$)/i;

export interface TargetRepoOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly label: string;
  readonly isMember: boolean;
}

export interface VerifierFieldsState extends CommandFields {
  readonly decider: CheckDecider;
  readonly verifierKind: VerifierKind;
  readonly targetKey: string | null;
  readonly prNumber: string;
  readonly branch: string;
  readonly repository: string;
  readonly relativePath: string;
  readonly expectedProof: string;
}

export function defaultVerifierFieldsState(): VerifierFieldsState {
  return {
    decider: "human",
    verifierKind: "none",
    targetKey: null,
    prNumber: "",
    branch: "",
    repository: "",
    relativePath: "",
    commandMode: "exec",
    executable: "",
    args: [],
    command: "",
    timeoutMs: 30_000,
    expectedProof: "",
  };
}

function verifierFieldsFromCheck(check: GoalCheck): VerifierFieldsState {
  const cfg = check.verifierConfig;
  const base: VerifierFieldsState = {
    ...defaultVerifierFieldsState(),
    decider: check.decider,
    verifierKind: cfg.kind,
    targetKey: cfg.kind === "none" ? null : projectKey(cfg.environmentId, cfg.projectId),
    expectedProof: check.expectedProof ?? "",
  };
  switch (cfg.kind) {
    case "none":
      return base;
    case "pr_merged":
      return {
        ...base,
        prNumber: String(cfg.pullRequestNumber),
        repository: cfg.repository ?? "",
      };
    case "ci_green":
      return {
        ...base,
        prNumber: cfg.pullRequestNumber !== undefined ? String(cfg.pullRequestNumber) : "",
        branch: cfg.branch ?? "",
        repository: cfg.repository ?? "",
      };
    case "file_exists":
      return {
        ...base,
        relativePath: cfg.relativePath,
      };
    case "command":
      return {
        ...base,
        commandMode: cfg.mode,
        ...(cfg.mode === "shell"
          ? { command: cfg.command }
          : { executable: cfg.executable, args: cfg.args.map((value, id) => ({ id, value })) }),
        timeoutMs: cfg.timeoutMs,
      };
  }
}

export function checkDraft(check: GoalCheck | null = null) {
  return {
    check,
    text: check?.text ?? "",
    fields: check ? verifierFieldsFromCheck(check) : defaultVerifierFieldsState(),
    expanded: false,
  };
}

type CheckDraft = ReturnType<typeof checkDraft>;

/** Only the form that submitted this exact draft can be cleared. A failed
 * RPC leaves it intact. Opening another check also replaces the draft. */
export async function saveCheckDraft(
  submitted: CheckDraft,
  save: () => Promise<unknown>,
  update: (apply: (current: CheckDraft) => CheckDraft) => void,
) {
  await save();
  update((current) => (current === submitted ? checkDraft() : current));
}

/** One Space owns the candidates for both creation and editing. Native
 * thread lookups remain available for existing links to archived work. */
export function buildCheckContext(
  state: EchoClientState,
  spaceId: SpaceId,
  t3Threads: ReturnType<typeof useT3ThreadShells>,
  t3Projects: ReturnType<typeof useT3Projects>,
) {
  // Lookup tables for thread shells, orchestrator threads, and environments
  const isInternalThread = internalThreadPredicate(state);
  const hiddenProjects = internalProjectKeys(t3Projects);
  const orchestratorProjectKeys = new Set(hiddenProjects);

  const threadShellMap = new Map<string, (typeof t3Threads)[number]>();
  const linkableThreads: Array<(typeof t3Threads)[number]> = [];
  for (const shell of t3Threads) {
    if (
      isInternalThread(shell) ||
      hiddenProjects.has(projectKey(shell.environmentId, shell.projectId))
    ) {
      orchestratorProjectKeys.add(projectKey(shell.environmentId, shell.projectId));
      continue;
    }
    threadShellMap.set(managedThreadKey(shell.environmentId, shell.id), shell);
    if (!shell.deletedAt && !shell.archivedAt) {
      linkableThreads.push(shell);
    }
  }

  const envNames = new Map<string, string>();
  for (const env of state.environments.values()) {
    if (env.status !== "removed") envNames.set(env.environmentId, env.name);
  }

  const threadStatusMap = buildThreadStatusMap(t3Threads);

  // Resolve target repository options for structured verifier creation/editing
  const spaceMembers = selectSpaceProjects(state, spaceId);
  const spaceMemberKeys = new Set(
    spaceMembers.map((m) => projectKey(m.project.environmentId, m.project.projectId)),
  );
  const t3ProjectLookup = new Map<string, (typeof t3Projects)[number]>();
  for (const tp of t3Projects) {
    t3ProjectLookup.set(projectKey(tp.environmentId, tp.id), tp);
  }

  const targetOptions: Array<TargetRepoOption> = [];
  const seenTargets = new Set<string>();
  for (const member of spaceMembers) {
    const key = projectKey(member.project.environmentId, member.project.projectId);
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);
    const tp = t3ProjectLookup.get(key);
    const envLabel = envNames.get(member.project.environmentId);
    const baseLabel = tp?.title ?? member.project.projectId;
    targetOptions.push({
      key,
      environmentId: member.project.environmentId,
      projectId: member.project.projectId,
      label: envLabel && envNames.size > 1 ? `${baseLabel} · ${envLabel}` : baseLabel,
      isMember: true,
    });
  }
  if (targetOptions.length === 0) {
    for (const tp of t3Projects) {
      if (tp.archivedAt != null) continue;
      const key = projectKey(tp.environmentId, tp.id);
      if (seenTargets.has(key)) continue;
      // Filter Master orchestrator workspaces out of fallback target repository options
      if (
        orchestratorProjectKeys.has(key) ||
        ORCHESTRATOR_WORKSPACE_SEGMENT.test(tp.workspaceRoot)
      ) {
        continue;
      }
      seenTargets.add(key);
      const envLabel = envNames.get(tp.environmentId);
      targetOptions.push({
        key,
        environmentId: tp.environmentId,
        projectId: tp.id,
        label: envLabel && envNames.size > 1 ? `${tp.title} · ${envLabel}` : tp.title,
        isMember: false,
      });
    }
  }

  const resolveVerifierDraft = (fields: VerifierFieldsState) => {
    const target = fields.targetKey
      ? targetOptions.find((o) => o.key === fields.targetKey)
      : targetOptions[0];
    if (
      fields.verifierKind === "command" &&
      target &&
      state.environments.get(target.environmentId)?.role !== "master"
    ) {
      return {
        ok: false,
        error: "Commands run on the Master. Select a Master repository or use a CI verifier.",
      } as const;
    }
    return buildVerifierConfigDraft({
      kind: fields.verifierKind,
      environmentId: target?.environmentId ?? null,
      projectId: target?.projectId ?? null,
      pullRequestNumber: fields.prNumber,
      branch: fields.branch,
      repository: fields.repository,
      relativePath: fields.relativePath,
      commandMode: fields.commandMode,
      executable: fields.executable,
      args: fields.args,
      command: fields.command,
      timeoutMs: fields.timeoutMs,
    });
  };

  return {
    state,
    spaceId,
    threadShellMap,
    threadStatusMap,
    linkableThreads,
    spaceMemberKeys,
    envNames,
    t3ProjectLookup,
    targetOptions,
    resolveVerifierDraft,
  };
}
export type CheckContext = ReturnType<typeof buildCheckContext>;
