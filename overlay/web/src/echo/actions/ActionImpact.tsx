import { LaunchRecovery } from "./LaunchRecovery";
import { useNavigate } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { useActionPermissions } from "./useActionPermissions";
import {
  isProjectPicker,
  launchCheckOperation,
  localizeSystemOptionLabel,
  redactCredentials,
  workerLaunchMode,
  workerThreadTitle,
  type Action,
} from "@echo/contracts";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import { useEcho, type EchoContextValue } from "../EchoProvider";
import {
  Button,
  readEnvironmentScope,
  runtimeModeConfig,
  useEnvironmentScope,
  useMessages,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { useOpenAction } from "./useActionOrigin";
import {
  actionSettingsLink,
  optionOnHold,
  actionDecision,
  describeActionEffect,
  isThreadDecision,
} from "./ActionView.logic";
import { actionImpactCopy } from "./actionLocale";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import { isOrdinaryReviewDecision } from "./reportItems";
import { OrdinaryReviewImpact } from "./ReportDecisionReceipt";
import { TaskApprovalSource } from "./TaskApprovalSource";

/** Show only operations attached to an actual selectable option. A stored
 * proposal alone does not grant authority to execute it. */
export function ActionImpact({
  action,
  panel = false,
}: {
  readonly action: Action;
  readonly panel?: boolean;
}) {
  const { state, activeHostEnvironmentId } = useEcho();
  const navigate = useNavigate();
  const grants = {
    settings: useEnvironmentScope(activeHostEnvironmentId, AuthSettingsWriteScope),
    projects: useEnvironmentScope(activeHostEnvironmentId, AuthOrchestrationOperateScope),
    machines: useEnvironmentScope(activeHostEnvironmentId, AuthAccessWriteScope),
  };
  const active = !action.spaceId || state.spaces.get(action.spaceId)?.status === "active";
  const settings = active && actionSettingsLink(action, grants);
  const { automation, replyHeld } = useActionPermissions(action);
  const { locale } = useActionDecisionLocale(action);
  const impactCopy = actionImpactCopy(locale);
  const held =
    action.status === "open" &&
    (replyHeld || action.options.some((opt) => optionOnHold(action, opt, automation)));
  const projects = useT3Projects();
  const threads = useT3ThreadShells();
  return (
    <>
      {active && action.status === "open" && launchCheckOperation(action) && (
        <LaunchRecovery
          key={action.id}
          action={action}
          canOperate={grants.projects}
          fr={locale === "fr"}
          paused={automation !== "running"}
        />
      )}
      {settings && action.status === "open" && (
        <Button
          size="sm"
          variant="outline"
          className="my-3 max-w-full"
          onClick={() => {
            if (
              !activeHostEnvironmentId ||
              !actionSettingsLink(action, {
                settings: readEnvironmentScope(activeHostEnvironmentId, AuthSettingsWriteScope),
                projects: readEnvironmentScope(
                  activeHostEnvironmentId,
                  AuthOrchestrationOperateScope,
                ),
                machines: readEnvironmentScope(activeHostEnvironmentId, AuthAccessWriteScope),
              })
            )
              return;
            if (settings.hash === "connections") {
              void navigate({ to: "/settings/connections" });
              return;
            }
            void navigate({
              to: "/settings/spaces",
              search: { spaceId: action.spaceId ?? undefined },
              hash: settings.hash,
            });
          }}
        >
          <ExternalLinkIcon className="size-3.5" />
          {locale === "fr" && settings.hash === "space-projects"
            ? "Ouvrir les projets de l’espace"
            : locale === "fr" && settings.hash === "space-budgets"
              ? "Ouvrir les limites d’automatisation"
              : locale === "fr" && settings.hash === "connections"
                ? "Ouvrir les environnements"
                : settings.label}
        </Button>
      )}
      {active &&
        action.source === "orchestrator" &&
        action.dedupeKey.startsWith("effect:operation:task:") && (
          <TaskApprovalSource action={action} />
        )}
      {active && isProjectPicker(action) && action.status === "resolved" && (
        <ProjectApproval action={action} />
      )}
      {held && (
        <p role="status" className="my-3 text-sm text-warning-foreground">
          {automation === "stopping"
            ? impactCopy.stoppingHold
            : replyHeld
              ? impactCopy.replyHold
              : impactCopy.approveHold}
        </p>
      )}
      <ActionImpactDetails
        panel={panel}
        action={action}
        environments={state.environments}
        projects={projects}
        threads={threads}
      />
    </>
  );
}

function ProjectApproval({ action }: { action: Action }) {
  const { state } = useEcho();
  const openAction = useOpenAction();
  const { locale } = useActionDecisionLocale(action);
  const impactCopy = actionImpactCopy(locale);
  const approval = [...state.actions.values()].find(
    (candidate) =>
      candidate.spaceId === action.spaceId &&
      candidate.source === "orchestrator" &&
      candidate.sourceRef === action.sourceRef &&
      candidate.kind === "approval" &&
      candidate.effect?.kind === "launch_thread" &&
      (candidate.status === "open" || candidate.status === "snoozed"),
  );
  if (!approval || action.resolution?.optionId === "cancel") return null;
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => openAction(approval.id, { spaceId: approval.spaceId })}
    >
      {impactCopy.reviewLaunchApproval}
    </Button>
  );
}

export function ActionImpactDetails({
  panel = false,
  action,
  environments,
  projects,
  threads,
}: {
  readonly action: Action;
  readonly panel?: boolean;
  readonly environments: EchoContextValue["state"]["environments"];
  readonly projects: ReturnType<typeof useT3Projects>;
  readonly threads: ReturnType<typeof useT3ThreadShells>;
}) {
  const messages = useMessages();
  const { locale, confirmedConversationLocale } = useActionDecisionLocale(action);
  const impactCopy = actionImpactCopy(locale);
  const decision = actionDecision(action);
  // The permission panel already describes each provider decision in its own row.
  if (action.status !== "open" || isThreadDecision(decision) || decision === "permission")
    return null;
  const operations = action.options.flatMap((option) => {
    const effect = option.effect;
    if (!effect || (effect.kind === "answer_request" && !effect.decision)) return [];
    const project =
      "projectId" in effect
        ? projects.find(
            (item) => item.environmentId === effect.environmentId && item.id === effect.projectId,
          )
        : null;
    const thread =
      "threadId" in effect
        ? threads.find(
            (item) => item.environmentId === effect.environmentId && item.id === effect.threadId,
          )
        : null;
    const machineName = environments.get(effect.environmentId)?.name.trim();
    const mode =
      effect.kind === "launch_thread" ? runtimeModeConfig[workerLaunchMode(effect)] : null;
    const machine = machineName && machineName !== effect.environmentId ? machineName : null;
    const projectTitle = project?.title.trim();
    const target =
      projectTitle && projectTitle !== project?.id
        ? projectTitle
        : workerThreadTitle(thread?.title, thread?.id);
    const label = localizeSystemOptionLabel(action, option, locale, {
      confirmedConversationLocale,
    });
    return [{ id: option.id, label, machine, target, effect, mode }];
  });
  if (!operations.length) {
    return isOrdinaryReviewDecision(action) ? (
      <OrdinaryReviewImpact action={action} panel={panel} />
    ) : null;
  }
  return (
    <section
      aria-label={impactCopy.sectionLabel}
      className="my-3 space-y-2 border-l-2 border-input pl-3 text-xs"
    >
      {operations.map(({ id, label, machine, target, effect, mode }) => (
        <div key={id} className="space-y-0.5 wrap-anywhere">
          <div className="font-medium">{label}</div>
          <p className="text-muted-foreground">{describeActionEffect(effect, locale)}</p>
          {mode && (
            <p>
              <strong>{messages(mode.label)}</strong> · {messages(mode.description)}
            </p>
          )}
          <p className="text-muted-foreground">
            {effect.kind === "launch_thread" && effect.checkoutDigest && effect.checkoutLabel ? (
              effect.checkoutLabel
            ) : (
              <>
                {target ??
                  ("projectId" in effect
                    ? impactCopy.unknownProject
                    : impactCopy.unknownThread)}{" "}
                · {machine ?? impactCopy.unknownMachine}
              </>
            )}
          </p>
          {action.source === "orchestrator" &&
            action.kind === "approval" &&
            effect.kind === "launch_thread" &&
            !effect.supervisedAssistance && (
              <details className="py-1">
                <summary className="cursor-pointer font-medium">
                  {impactCopy.fullWorkerPrompt}
                </summary>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md bg-muted p-2 text-xs">
                  {redactCredentials(effect.prompt)}
                </pre>
              </details>
            )}
          {!target || !machine ? (
            <details className="text-muted-foreground">
              <summary className="cursor-pointer hover:text-foreground">
                {impactCopy.targetDetails}
              </summary>
              <div>
                {impactCopy.machineId} · <code>{effect.environmentId}</code>
              </div>
              {"projectId" in effect ? (
                <div>
                  {impactCopy.projectId} · <code>{effect.projectId}</code>
                </div>
              ) : null}
              {"threadId" in effect && effect.threadId ? (
                <div>
                  {impactCopy.threadId} · <code>{effect.threadId}</code>
                </div>
              ) : null}
            </details>
          ) : null}
        </div>
      ))}
    </section>
  );
}
