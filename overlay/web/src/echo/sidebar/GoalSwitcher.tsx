import { selectSpaceGoals } from "@echo/client-runtime/state/goals";
import type { Goal, SpaceId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CircleCheckIcon, CirclePauseIcon, CirclePlusIcon, TargetIcon } from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { boardDestination, resolveEchoRouteTarget } from "../routes/echoRoutes";
import {
  Combobox,
  ComboboxItem,
  ComboboxTrigger,
  ScopeRowIcon,
  SidebarHeaderIconButton,
  VirtualizedComboboxList,
  textDirection,
  useComboboxFilter,
  useGT,
  useOrderWhileOpen,
  useSidebarMobile,
} from "../t3";
import { ScopePickerPopup, useScopePicker } from "./ScopePickerPopup";
import { useOrderedGoals } from "./useSidebarOutline";

const ADD = "add";
const ALL = "all";
const goalKey = (goal: Goal) => `goal:${goal.id}`;

export function GoalSwitcher({ spaceId }: { readonly spaceId: SpaceId }) {
  const gt = useGT();
  const { state, status } = useEcho();
  const navigate = useNavigate();
  const { pathname } = useShownWorkspacePathname();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [creating, setCreating] = useState(false);
  const [popupMounted, setPopupMounted] = useState(false);
  const picker = useScopePicker();
  const { open, query, changeOpen, combobox } = picker;
  const filter = useComboboxFilter();
  const route = resolveEchoRouteTarget(pathname);
  const current = route?.kind === "goal" ? state.goals.get(route.goalId) : null;
  const selected = current?.spaceId === spaceId ? goalKey(current) : ALL;
  const active = state.spaces.get(spaceId)?.status === "active";
  const canCreate = active && status === "connected";
  // Retain the rows until the closing animation finishes, like Projects.
  const visible = open || popupMounted;
  const ordered = useOrderedGoals(visible ? selectSpaceGoals(state, spaceId) : [], spaceId);
  const goals = useOrderWhileOpen(ordered, goalKey, visible);
  const byKey = new Map(goals.map((goal) => [goalKey(goal), goal]));
  const keys = [ADD, ALL, ...byKey.keys()];
  const search = query.trim().normalize("NFC");
  const filtered = search
    ? goals.filter((goal) => filter.contains(goal.title.normalize("NFC"), search)).map(goalKey)
    : keys;

  function labelForKey(key: string) {
    if (key === ADD) return gt`Add goal`;
    if (key === ALL) return gt`All goals`;
    return byKey.get(key)?.title ?? "";
  }

  function openGoal(goal: Goal) {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/echo/spaces/$spaceId/goals/$goalId",
      params: { spaceId: goal.spaceId, goalId: goal.id },
    });
  }

  function select(key: string | null) {
    if (!key || !active) return;
    changeOpen(false);
    if (key === ADD) {
      if (canCreate) setCreating(true);
      return;
    }
    if (key === ALL) {
      if (isMobile) setOpenMobile(false);
      void navigate(boardDestination(spaceId, null));
      return;
    }
    const goal = byKey.get(key);
    if (goal) openGoal(goal);
  }

  return (
    <>
      <Combobox
        items={keys}
        filteredItems={filtered}
        autoHighlight
        virtualized
        itemToStringLabel={labelForKey}
        open={open}
        onOpenChange={(next, details) => {
          if (details.isCanceled) return;
          if (next) setPopupMounted(true);
          changeOpen(next);
        }}
        onOpenChangeComplete={(next) => {
          if (!next) setPopupMounted(false);
        }}
        onItemHighlighted={(key, details) => combobox.onItemHighlighted(open, key, details)}
        value={selected}
        onValueChange={select}
      >
        <ComboboxTrigger
          render={
            <SidebarHeaderIconButton
              data-goal-switcher=""
              label={gt`Goals`}
              disabled={!active}
              className={selected === ALL ? undefined : "bg-sidebar-row-hover"}
            />
          }
        >
          <TargetIcon className="size-4" />
        </ComboboxTrigger>
        <ScopePickerPopup picker={picker} kind="goal" filtered={filtered} onSelect={select}>
          <VirtualizedComboboxList
            items={filtered}
            controller={combobox}
            extraData={{ goals, selected, canCreate }}
            initialSelectedIndex={selected === ALL ? -1 : keys.indexOf(selected)}
            searchQuery={query}
            renderItem={(key, index) => {
              const goal = byKey.get(key);
              const label = labelForKey(key);
              const isSelected = selected === key;
              const paused = goal?.status === "paused";
              const achieved = goal?.status === "achieved";
              const Icon =
                key === ADD
                  ? CirclePlusIcon
                  : paused
                    ? CirclePauseIcon
                    : achieved
                      ? CircleCheckIcon
                      : TargetIcon;
              return (
                <ComboboxItem
                  key={key}
                  index={index}
                  value={key}
                  disabled={key === ADD && !canCreate}
                  aria-posinset={index + 1}
                  aria-setsize={filtered.length}
                  aria-selected={isSelected}
                  hideIndicator
                  data-selected={undefined}
                >
                  <ScopeRowIcon isSelected={isSelected}>
                    <Icon className="size-4 shrink-0" />
                  </ScopeRowIcon>
                  <span
                    className="min-w-0 truncate text-sm"
                    dir={textDirection(label)}
                    title={label}
                  >
                    {label}
                  </span>
                  <span className="ms-auto flex h-7 shrink-0 items-center text-xs text-muted-foreground sm:h-6">
                    {paused ? gt`Paused` : achieved ? gt`Achieved` : null}
                  </span>
                </ComboboxItem>
              );
            }}
          />
        </ScopePickerPopup>
      </Combobox>
      {creating && active && (
        <CreateGoalDialog open spaceId={spaceId} onOpenChange={setCreating} onCreated={openGoal} />
      )}
    </>
  );
}
