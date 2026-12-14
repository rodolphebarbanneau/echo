import { useClockMs } from "./useClockMs";
import { useOrderedActions } from "../sidebar/useSidebarOutline";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectHandledForYouActions, selectOpenActions } from "@echo/client/state/actions";
import type { EchoClientState } from "@echo/client/sync";
import type { SpaceId } from "@echo/contracts";
import { BrainIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useContext, useEffect, useState } from "react";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { CreateSpaceDialog } from "../components/CreateSpaceDialog";
import { EchoMark } from "../components/EchoBrand";
import { BoardActionContext } from "../actions/useActionOrigin";
import {
  isEditableOrModalActive,
  isInteractiveEnterTarget,
  shouldIgnoreEchoKey,
} from "../echoKeys";
import { useBoardEditStore } from "../stores/boardEditStore";
import { Button, Kbd, useT3ThreadShells } from "../t3";
import { useBoardNavigation } from "./useBoardNavigation";
import {
  isThreadWorking,
  selectScopedWorkThreads,
  selectScopedMergedEffects,
} from "./boardActivity";

function formatBriefKickerDateTime(nowMs: number): string {
  const date = new Date(nowMs);
  const parts = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const weekday = pick("weekday");
  const day = pick("day");
  const month = pick("month");
  const hour = pick("hour");
  const minute = pick("minute");
  return `${weekday} ${day} ${month}, ${hour}:${minute}`;
}

export function BriefWidget({
  state,
  spaceId,
  hideNewSpaceCta = false,
  optionsMenu,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
  readonly hideNewSpaceCta?: boolean | undefined;
  readonly optionsMenu?: ReactNode;
}) {
  const { embeddedInOrbit, openAction, openSpace, openGoal, askOrchestrator } = useBoardNavigation({
    spaceId,
  });
  const t3Threads = useT3ThreadShells();
  const editing = useBoardEditStore((s) => s.editing);
  const nowMs = useClockMs(30_000);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [createGoalOpen, setCreateGoalOpen] = useState(false);

  const space = spaceId ? (state.spaces.get(spaceId) ?? null) : null;
  const workspaceActions = useOrderedActions(selectOpenActions(state, spaceId), spaceId);
  const openActions = useContext(BoardActionContext)?.actions ?? workspaceActions;
  const firstAction = openActions[0] ?? null;
  const scopedThreads = selectScopedWorkThreads(state, t3Threads, spaceId);
  const workingCount = scopedThreads.filter(isThreadWorking).length;
  const landedCount = selectScopedMergedEffects(state, spaceId).length;
  const handledCount = selectHandledForYouActions(state, spaceId).length;

  useEffect(() => {
    if (!firstAction || editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (shouldIgnoreEchoKey(event) || isEditableOrModalActive(event.target)) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          "[data-orbit-conversation-sheet], [data-orbit-conversation-canvas]",
        ) !== null
      ) {
        return;
      }
      if (isInteractiveEnterTarget(event.target)) return;
      event.preventDefault();
      openAction(firstAction.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, firstAction, openAction]);

  const primaryLine =
    openActions.length === 0
      ? "Nothing waits on you."
      : `${openActions.length} ${openActions.length === 1 ? "thing waits" : "things wait"} on you.`;
  const secondaryParts: Array<string> = [];
  if (workingCount > 0) {
    secondaryParts.push(`${workingCount} working`);
  }
  if (landedCount > 0) {
    secondaryParts.push(`${landedCount} landed`);
  }
  if (handledCount > 0) {
    secondaryParts.push(`${handledCount} handled for you`);
  }
  const secondaryLine =
    secondaryParts.length > 0 ? `${secondaryParts.join(" · ")}.` : "Nothing is running.";
  const dateTimeLabel = formatBriefKickerDateTime(nowMs);
  const primaryActionLabel = openActions.length === 1 ? "See what waits" : "Start with the first";

  return (
    <div className="pb-1">
      <header className="flex min-h-7 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <EchoMark size={16} working={workingCount > 0} />
          {space ? (
            <>
              <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-medium text-foreground/90">
                <SpaceIcon space={space} size={14} />
                <span className="truncate">{space.name}</span>
              </span>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
            </>
          ) : null}
          <span className="tabular-nums">{dateTimeLabel}</span>
        </div>
        {optionsMenu}
      </header>

      <h1 className="mt-3.5 max-w-[26ch] text-[26px] leading-[1.16] font-semibold tracking-[-0.024em] text-balance text-foreground @min-[460px]/tile:text-[32px]">
        {primaryLine}{" "}
        <span className="block text-muted-foreground tabular-nums">{secondaryLine}</span>
      </h1>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {firstAction ? (
          <>
            <Button onClick={() => openAction(firstAction.id)}>
              <span>{primaryActionLabel}</span>
              <Kbd className="ml-1 hidden border-transparent bg-primary-foreground/15 text-primary-foreground @min-[460px]/tile:inline-flex">
                Enter
              </Kbd>
            </Button>
            <Button variant="outline" onClick={askOrchestrator}>
              <BrainIcon className="size-3.5" />
              <span>Ask for something new</span>
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={askOrchestrator}>
              <BrainIcon className="size-3.5" />
              <span>Ask for something new</span>
            </Button>
            {spaceId ? (
              <Button variant="outline" onClick={() => setCreateGoalOpen(true)}>
                <PlusIcon className="size-3.5" />
                <span>New goal</span>
              </Button>
            ) : !hideNewSpaceCta ? (
              <Button variant="outline" onClick={() => setCreateSpaceOpen(true)}>
                <PlusIcon className="size-3.5" />
                <span>New space</span>
              </Button>
            ) : null}
          </>
        )}
      </div>

      {!spaceId ? (
        <CreateSpaceDialog
          open={createSpaceOpen}
          onOpenChange={setCreateSpaceOpen}
          {...(embeddedInOrbit ? { onCreated: (created) => openSpace(created.id, "board") } : {})}
        />
      ) : (
        <CreateGoalDialog
          spaceId={spaceId}
          open={createGoalOpen}
          onOpenChange={setCreateGoalOpen}
          {...(embeddedInOrbit
            ? { onCreated: (created) => openGoal(created.spaceId, created.id) }
            : {})}
        />
      )}
    </div>
  );
}
