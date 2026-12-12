import type { Action } from "@echo/contracts";
import { useEcho } from "../EchoProvider";
import { useT3Projects, useT3ThreadShells } from "../t3";
import { actionDecision, describeActionEffect, isThreadDecision } from "./ActionView.logic";

/** Show only operations attached to an actual selectable option. A stored
 * proposal alone does not grant authority to execute it. */
export function ActionImpact({ action }: { readonly action: Action }) {
  const { state } = useEcho();
  const projects = useT3Projects();
  const threads = useT3ThreadShells();
  if (action.status !== "open" || isThreadDecision(actionDecision(action))) return null;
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
    const machine = state.environments.get(effect.environmentId)?.name ?? effect.environmentId;
    const target =
      project?.title ??
      thread?.title ??
      ("projectId" in effect ? effect.projectId : effect.threadId);
    return [
      { id: option.id, label: option.label, machine, target, detail: describeActionEffect(effect) },
    ];
  });
  if (!operations.length) return null;
  return (
    <section
      aria-label="What happens next"
      className="my-3 space-y-2 border-l-2 border-input pl-3 text-xs"
    >
      {operations.map((operation) => (
        <div key={operation.id} className="space-y-0.5 wrap-anywhere">
          <div className="font-medium">{operation.label}</div>
          <p className="text-muted-foreground">{operation.detail}</p>
          <p className="text-muted-foreground">
            {operation.target} · {operation.machine}
          </p>
        </div>
      ))}
    </section>
  );
}
