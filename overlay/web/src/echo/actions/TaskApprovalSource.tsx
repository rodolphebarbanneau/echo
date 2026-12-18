import { selectThreadAssignment } from "@echo/client/state/spaces";
import { ECHO_RPC_METHODS, type Action, type WorkerApprovalSource } from "@echo/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import { taskApprovalHistory } from "../orchestrator/workerOperation";
import { useRecoveryLanguage, useReportAccess } from "./recoverySubjects";

// Only mounted in Action detail. A new host or access generation discards
// both cached text and in-flight reads before rendering the next decision.
export function TaskApprovalSource({ action }: { action: Action }) {
  const { activeHostEnvironmentId, state, status } = useEcho();
  const access = useReportAccess(state, action);
  const fr = useRecoveryLanguage() === "fr";
  if (
    !activeHostEnvironmentId ||
    status !== "connected" ||
    (state.hello?.permissions && !state.hello.permissions.includes(AuthOrchestrationReadScope))
  )
    return <SourceUnavailable fr={fr} />;
  return (
    <SourceDetails
      key={JSON.stringify([activeHostEnvironmentId, access, action.id, action.status])}
      action={action}
      fr={fr}
    />
  );
}

function SourceUnavailable({ fr }: { fr: boolean }) {
  return (
    <p role="status" className="my-3 text-xs text-muted-foreground">
      {fr ? "La tâche d’origine est indisponible." : "The original task is unavailable."}
    </p>
  );
}

function SourceDetails({ action, fr }: { action: Action; fr: boolean }) {
  const { rpc, state } = useEcho();
  const [source, setSource] = useState<WorkerApprovalSource | null>();
  const actionId = action.id;
  useEffect(() => {
    let active = true;
    void rpc<WorkerApprovalSource | null>(ECHO_RPC_METHODS.actionsApprovalSource, {
      actionId,
    }).then(
      (row) => {
        if (active) setSource(row);
      },
      () => {
        if (active) setSource(null);
      },
    );
    return () => {
      active = false;
    };
  }, [actionId, rpc]);
  if (source === undefined)
    return (
      <p role="status" className="my-3 text-xs text-muted-foreground">
        {fr ? "Chargement de la tâche…" : "Loading the original task…"}
      </p>
    );
  if (!source) return <SourceUnavailable fr={fr} />;
  const owner = selectThreadAssignment(state, source.environmentId, source.threadId);
  if (owner?.spaceId !== action.spaceId || owner?.revision !== source.assignmentRevision)
    return <SourceUnavailable fr={fr} />;
  const { steps, note } = taskApprovalHistory(state, action, fr);
  return (
    <section className="my-3 space-y-1 text-sm wrap-anywhere">
      <h3 className="font-medium">
        {fr ? "Tâche d’origine" : "Original task"} · {source.title}
      </h3>
      <p>{source.task}</p>
      <details className="text-xs">
        <summary className="cursor-pointer py-1 font-medium hover:underline">
          {fr ? "Historique de l’opération" : "Operation history"} · {steps.at(-1)?.label}
        </summary>
        <ol className="space-y-1 border-l border-border pl-3">
          {steps.map(({ label, at }) => (
            <li key={label} className="flex flex-wrap justify-between gap-x-3">
              <span>{label}</span>
              {at && (
                <time dateTime={at} className="text-muted-foreground tabular-nums">
                  {new Date(at).toLocaleString(fr ? "fr" : "en", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
              )}
            </li>
          ))}
        </ol>
        {note && <p className="mt-2 text-muted-foreground">{note}</p>}
      </details>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer hover:text-foreground">
          {fr ? "Rapport source" : "Source report"} · {source.runId}
        </summary>
        <p>
          Machine · {state.environments.get(source.environmentId)?.name ?? source.environmentId}
        </p>
        <p>
          {fr ? "Conversation" : "Thread"} · {source.threadId}
        </p>
        <p>
          {fr ? "Tâche" : "Task"} · {source.itemId}
        </p>
      </details>
    </section>
  );
}
