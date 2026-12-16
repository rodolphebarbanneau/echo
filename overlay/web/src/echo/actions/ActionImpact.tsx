import { useNavigate } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { useActionPermissions } from "./useActionPermissions";
import { workerLaunchMode, workerThreadTitle, type Action } from "@echo/contracts";
import { useEcho, type EchoContextValue } from "../EchoProvider";
import { Button, runtimeModeConfig, useMessages, useT3Projects, useT3ThreadShells } from "../t3";
import {
  actionSettingsLink,
  optionOnHold,
  actionDecision,
  describeActionEffect,
  isThreadDecision,
} from "./ActionView.logic";
import { isOrdinaryReviewDecision } from "./reportItems";
import { OrdinaryReviewImpact } from "./ReportDecisionReceipt";

/** Show only operations attached to an actual selectable option. A stored
 * proposal alone does not grant authority to execute it. */
export function ActionImpact({
  action,
  panel = false,
}: {
  readonly action: Action;
  readonly panel?: boolean;
}) {
  const { state } = useEcho();
  const navigate = useNavigate();
  const settings = actionSettingsLink(action);
  const { automation, replyHeld } = useActionPermissions(action);
  const held =
    action.status === "open" &&
    (replyHeld || action.options.some((opt) => optionOnHold(action, opt, automation)));
  const projects = useT3Projects();
  const threads = useT3ThreadShells();
  return (
    <>
      {settings && action.status === "open" && (
        <Button
          size="sm"
          variant="outline"
          className="my-3 max-w-full"
          onClick={() =>
            void navigate({
              to: "/settings/spaces",
              search: { spaceId: action.spaceId ?? undefined },
              hash: settings.hash,
            })
          }
        >
          <ExternalLinkIcon className="size-3.5" />
          {settings.label}
        </Button>
      )}
      {held && (
        <p role="status" className="my-3 text-sm text-warning-foreground">
          {automation === "stopping"
            ? "Stopping workers. Replies are on hold."
            : replyHeld
              ? "Resume automation to send your reply to the worker."
              : "Resume automation to approve or start work."}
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
    return [{ id: option.id, label: option.label, machine, target, effect, mode }];
  });
  if (!operations.length) {
    return isOrdinaryReviewDecision(action) ? (
      <OrdinaryReviewImpact action={action} panel={panel} />
    ) : null;
  }
  return (
    <section
      aria-label="What happens next"
      className="my-3 space-y-2 border-l-2 border-input pl-3 text-xs"
    >
      {operations.map(({ id, label, machine, target, effect, mode }) => (
        <div key={id} className="space-y-0.5 wrap-anywhere">
          <div className="font-medium">{label}</div>
          <p className="text-muted-foreground">{describeActionEffect(effect)}</p>
          {mode && (
            <p>
              <strong>{messages(mode.label)}</strong> · {messages(mode.description)}
            </p>
          )}
          <p className="text-muted-foreground">
            {target ?? ("projectId" in effect ? "Unknown project" : "Unknown thread")} ·{" "}
            {machine ?? "Unknown machine"}
          </p>
          {!target || !machine ? (
            <details className="text-muted-foreground">
              <summary className="cursor-pointer hover:text-foreground">Target details</summary>
              <div>
                Machine ID · <code>{effect.environmentId}</code>
              </div>
              {"projectId" in effect ? (
                <div>
                  Project ID · <code>{effect.projectId}</code>
                </div>
              ) : null}
              {"threadId" in effect && effect.threadId ? (
                <div>
                  Thread ID · <code>{effect.threadId}</code>
                </div>
              ) : null}
            </details>
          ) : null}
        </div>
      ))}
    </section>
  );
}
