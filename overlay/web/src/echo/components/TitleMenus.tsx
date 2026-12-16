import { selectSpaceGoals } from "@echo/client/state/goals";
import type { Action, ActionId, ActionKind, Goal, GoalId } from "@echo/contracts";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CirclePauseIcon,
  HelpCircleIcon,
  ShieldAlertIcon,
  TargetIcon,
} from "lucide-react";
import { useEcho } from "../EchoProvider";
import { actionKindLabel, actionTitleLookup } from "../actions/ActionView.logic";
import { useOrderedGoals } from "../sidebar/useSidebarOutline";
import { useGT, useT3ThreadShells } from "../t3";
import { BreadcrumbMenu } from "./BreadcrumbMenu";

const kindIcons = {
  approval: ShieldAlertIcon,
  input: HelpCircleIcon,
  review: CheckCircle2Icon,
  failed: AlertTriangleIcon,
} satisfies Record<ActionKind, typeof TargetIcon>;

export function ActionKindIcon({
  kind,
  className = "size-3.5 shrink-0",
}: {
  kind: ActionKind;
  className?: string;
}) {
  const Icon = kindIcons[kind];
  return <Icon className={className} />;
}

export function ActionTitleMenu({
  action,
  actions,
  onSelect,
}: {
  readonly action: Action;
  readonly actions: readonly Action[];
  readonly onSelect: (id: ActionId) => void;
}) {
  const gt = useGT();
  const { state } = useEcho();
  const icon = <ActionKindIcon kind={action.kind} />;
  const titleFor = actionTitleLookup(useT3ThreadShells());
  const title = titleFor(action);
  // A direct link to a past decision has no live queue. Never invent one.
  if (!actions.some((item) => item.id === action.id)) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {icon}
        <span className="truncate" title={title}>
          {title}
        </span>
      </span>
    );
  }
  return (
    <BreadcrumbMenu
      label={title}
      ariaLabel={gt`Switch action: ${{ title }}`}
      placeholder={gt`Search actions...`}
      icon={icon}
      selectedId={action.id}
      items={actions.map((item) => ({
        id: item.id,
        label: titleFor(item),
        icon: <ActionKindIcon kind={item.kind} className="size-4" />,
        detail: item.spaceId ? state.spaces.get(item.spaceId)?.name : gt`Root`,
        keywords: actionKindLabel(item),
      }))}
      onSelect={(id) => {
        const target = actions.find((item) => item.id === id);
        if (target) onSelect(target.id);
      }}
    />
  );
}

export function GoalTitleMenu({
  goal,
  onSelect,
}: {
  readonly goal: Goal;
  readonly onSelect: (id: GoalId) => void;
}) {
  const gt = useGT();
  const { state } = useEcho();
  const goals = useOrderedGoals(selectSpaceGoals(state, goal.spaceId), goal.spaceId);
  return (
    <BreadcrumbMenu
      label={gt`Goals`}
      ariaLabel={gt`Switch goal: ${{ title: goal.title }}`}
      placeholder={gt`Search goals...`}
      icon={<TargetIcon />}
      selectedId={goal.id}
      items={goals.map((item) => ({
        id: item.id,
        label: item.title,
        icon:
          item.status === "paused" ? (
            <CirclePauseIcon />
          ) : item.status === "achieved" ? (
            <CheckCircle2Icon />
          ) : (
            <TargetIcon />
          ),
        detail:
          item.status === "paused"
            ? gt`Paused`
            : item.status === "achieved"
              ? gt`Achieved`
              : undefined,
      }))}
      onSelect={(id) => {
        const target = goals.find((item) => item.id === id);
        if (target) onSelect(target.id);
      }}
    />
  );
}
