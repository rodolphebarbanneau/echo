import { msg } from "gt-react";
import type { OrchestratorWork, ScopedThreadRef, SpaceId, WakeRecord } from "@echo/contracts";
import { echoProviderReady } from "@echo/contracts";
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import {
  BotMessageSquareIcon,
  ChevronRightIcon,
  CpuIcon,
  GaugeIcon,
  InboxIcon,
  ListChecksIcon,
  MessageSquareTextIcon,
  MonitorIcon,
  PauseCircleIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  TargetIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEcho } from "../EchoProvider";
import { shouldIgnoreEchoKey } from "../echoKeys";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  OrderedDetailsBlocks,
  PanelLayoutControls,
  type PanelLayoutControlsProps,
  ThreadDetailsCard,
  ThreadDetailsContext,
  ThreadDetailsControl,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
  cn,
  ThreadDetailsSection,
  ThreadDetailsTasks,
  ThreadDetailsUsage,
  findLatestTaskList,
  getClientSettings,
  getTriggerDisplayModelName,
  primaryServerKeybindingsAtom,
  resolveShortcutCommand,
  scopeThreadRef,
  updateClientSettings,
  useAtomValue,
  useClientSettings,
  useEnvironment,
  useEnvironmentProviders,
  useGT,
  useMessages,
  useOwnerWindow,
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadVisibleTurnItems,
  useRightPanelStore,
  useThreadRelationshipShells,
} from "../t3";
import { detailsLayout, editDetails, type DetailId } from "./detailsLayout";

const catalog = [
  { id: "orchestrator", group: null, label: msg("Orchestrator") },
  { id: "workers", group: null, label: msg("Workers") },
  { id: "actions", group: null, label: msg("Actions") },
  { id: "goals", group: null, label: msg("Goals") },
  { id: "sideChats", group: null, label: msg("Side chats") },
  { id: "tasks", group: null, label: msg("Agent tasks") },
  { id: "usage", group: null, label: msg("Usage limits") },
  { id: "context", group: null, label: msg("Context window") },
  { id: "automation", group: null, label: msg("Automation") },
] as const;

interface Props {
  readonly spaceId: SpaceId | null;
  readonly work: OrchestratorWork | null;
  readonly onOpenSurface: (
    kind: "workers" | "activity" | "side-chat" | "actions" | "goals" | "history",
  ) => void;
}

type Surface = Parameters<Props["onOpenSurface"]>[0];
type Controls = PanelLayoutControlsProps &
  Required<Pick<PanelLayoutControlsProps, "threadPanelPopoverHandle">>;

/** Only full-stage conversations opt into the embedded ChatView's details slot. */
export interface OrchestratorDetailsSlot {
  readonly rightPanelOpen: boolean;
  readonly render: (threadRef: ScopedThreadRef, controls: Controls) => ReactNode;
}

function changeLayout(edit: Parameters<typeof editDetails>[1]) {
  void updateClientSettings({
    orchestratorDetails: editDetails(getClientSettings().orchestratorDetails, edit),
  });
}

/** Keep the card in ChatCanvas for native sizing, density and inline persistence.
 * Only the toggle belongs in the conversation's external header. */
export function OrchestratorDetails(
  props: Props & {
    readonly threadRef: ScopedThreadRef;
    readonly controls: Controls;
    readonly header: HTMLElement;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const owner = useOwnerWindow();
  const { threadRef, controls, header } = props;
  const { threadId, environmentId } = threadRef;
  const { onToggleThreadPanel, threadPanelPopoverHandle } = controls;
  const anchor = useRef<HTMLSpanElement>(null);
  const keys = useAtomValue(primaryServerKeybindingsAtom);
  const stored = useClientSettings((s) => s.orchestratorDetails);
  const { order, hidden } = detailsLayout(stored);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  // An embedded ChatView omits the native header and its shortcut registration.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        shouldIgnoreEchoKey(event) ||
        resolveShortcutCommand(event, keys) !== "threadPanel.toggle"
      )
        return;
      if (
        !anchor.current?.getClientRects().length ||
        anchor.current.parentElement?.closest("[inert], [aria-hidden=true]")
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest("[data-keybinding-capture], .xterm")
      )
        return;
      if (
        owner.document.querySelector("[data-app-modal], [data-slot=menu-popup]:not([data-closed])")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      onToggleThreadPanel();
    };
    owner.addEventListener("keydown", onKey, true);
    return () => owner.removeEventListener("keydown", onKey, true);
  }, [owner, keys, onToggleThreadPanel]);
  useEffect(
    () => () => {
      useRightPanelStore
        .getState()
        .setThreadPanelOpen(scopeThreadRef(environmentId, threadId), "popover", false);
    },
    [environmentId, threadId],
  );
  return (
    <>
      {createPortal(
        <>
          {/* Anchor the popover to the entire header, never to the narrow trigger. */}
          <span
            ref={anchor}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 [-webkit-app-region:initial]"
          />
          <PanelLayoutControls
            {...controls}
            showTerminalControl={false}
            showRightPanelControl={false}
          />
        </>,
        header,
      )}
      <ThreadDetailsCard
        threadRef={threadRef}
        anchor={anchor}
        handle={threadPanelPopoverHandle}
        contentKey={order.join() + ":" + [...hidden].join()}
        onContextMenu={(event) => {
          if (
            !(event.target instanceof Element) ||
            !event.currentTarget.contains(event.target) ||
            event.target.closest("input,textarea,[contenteditable],a[href]") ||
            owner.getSelection()?.isCollapsed === false
          )
            return;
          event.preventDefault();
          setMenuPosition({ x: event.clientX, y: event.clientY });
        }}
      >
        {(density) => (
          <>
            <DetailsContent {...props} order={order} hidden={hidden} density={density} />
            <div className="border-t border-border/65 p-2">
              <ThreadDetailsControl
                tone="muted"
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setMenuPosition({ x: rect.left, y: rect.bottom });
                }}
              >
                <SlidersHorizontalIcon aria-hidden className="size-4" />
                {gt`Choose what to show`}
              </ThreadDetailsControl>
            </div>
            <Menu
              open={menuPosition !== null}
              onOpenChange={(visible) => {
                if (!visible) setMenuPosition(null);
              }}
            >
              <MenuPopup
                anchor={
                  menuPosition
                    ? {
                        getBoundingClientRect: () =>
                          new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                      }
                    : undefined
                }
                align="start"
                side="bottom"
              >
                <MenuGroup>
                  <MenuGroupLabel>{gt`Show in Orchestrator details`}</MenuGroupLabel>
                  {catalog.map(({ id, label }) => (
                    <MenuCheckboxItem
                      key={id}
                      checked={!hidden.has(id)}
                      onCheckedChange={(visible) => changeLayout({ id, visible })}
                    >
                      {m(label)}
                    </MenuCheckboxItem>
                  ))}
                </MenuGroup>
                <MenuSeparator />
                <MenuItem
                  disabled={Object.keys(stored).length === 0}
                  onClick={() => void updateClientSettings({ orchestratorDetails: {} })}
                >
                  {gt`Reset to default`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        )}
      </ThreadDetailsCard>
    </>
  );
}

function Entry({
  icon: Icon,
  label,
  children,
  onClick,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly children?: ReactNode;
  readonly onClick?: () => void;
}) {
  const row = (
    <>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 flex-1 truncate text-end text-xs text-muted-foreground tabular-nums">
        {children}
      </span>
      {onClick && (
        <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      )}
    </>
  );
  return onClick ? (
    <ThreadDetailsControl onClick={onClick}>{row}</ThreadDetailsControl>
  ) : (
    <div className={cn("flex items-center", THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS)}>{row}</div>
  );
}

function DetailsContent({
  spaceId,
  work,
  onOpenSurface,
  threadRef,
  density,
  order,
  hidden,
}: Props & {
  readonly threadRef: ScopedThreadRef;
  readonly density: "full" | "compact" | "essential";
  readonly order: readonly DetailId[];
  readonly hidden: ReadonlySet<DetailId>;
}) {
  const gt = useGT();
  const { state } = useEcho();
  const navigate = useNavigate();
  const master = useEnvironment(threadRef.environmentId);
  const providers = useEnvironmentProviders().get(threadRef.environmentId);
  const shell = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const model = projection?.thread.modelSelection ?? shell?.modelSelection;
  const selectedProvider = providers?.find((provider) => provider.instanceId === model?.instanceId);
  const catalogModel = selectedProvider?.models.find(
    (entry) => entry.slug === model?.model && !entry.isLegacy,
  );
  const connected = state.status === "connected";
  const unavailable =
    connected && providers && model && (!echoProviderReady(selectedProvider) || !catalogModel);
  const items = useQuietThreadVisibleTurnItems(threadRef);
  const session = projection?.providerThreads.find(
    (t) => t.id === projection.thread.activeProviderThreadId,
  );
  const context = deriveLatestContextWindowSnapshot(
    items,
    latestProviderTurnTokenUsage(
      projection ? keptProviderTurns(projection) : [],
      projection,
      session,
    ),
    session,
  );
  const tasks = findLatestTaskList(projection);
  const chats = useThreadRelationshipShells(threadRef).filter(
    (t) => t.lineage.parentThreadId === threadRef.threadId && t.lineage.sideChat,
  );
  const space = spaceId ? state.spaces.get(spaceId) : null;
  let pending = 0;
  let snoozed = 0;
  for (const action of state.actions.values()) {
    if (spaceId && action.spaceId !== spaceId) continue;
    if (action.status === "open") pending++;
    if (action.status === "snoozed") snoozed++;
  }
  const activeGoals = new Set(
    [...state.goals.values()]
      .filter((g) => g.status === "active" && (!spaceId || g.spaceId === spaceId))
      .map((g) => g.id),
  );
  let met = 0;
  let total = 0;
  for (const check of state.checks.values()) {
    if (!activeGoals.has(check.goalId) || check.status === "removed" || check.status === "proposed")
      continue;
    total++;
    if (check.met) met++;
  }
  const byStatus = (status: "working" | "waiting" | "completed") =>
    work?.workers.filter((worker) => worker.status === status).length ?? 0;
  const budget = work?.budget;
  const usage = work?.wakeUsage;
  let latestWake: WakeRecord | undefined;
  for (const wake of state.wakes.values()) {
    if (wake.spaceId !== spaceId || wake.status === "skipped" || wake.status === "queued") continue;
    if (!latestWake || wake.createdAt > latestWake.createdAt) latestWake = wake;
  }
  const close = () => useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
  const open = (kind: Surface) => {
    close();
    onOpenSurface(kind);
  };
  const blocks: Record<DetailId, ReactNode> = {
    orchestrator: (
      <ThreadDetailsSection
        title={gt`Orchestrator`}
        headingId="orchestrator-heading"
        showHeading={false}
      >
        <Entry icon={BotMessageSquareIcon} label={gt`Orchestrator`} onClick={() => open("history")}>
          {space?.name ?? (spaceId ? gt`Space` : gt`Root`)}
        </Entry>
        <Entry icon={MonitorIcon} label={gt`Master`}>
          {master?.label ?? gt`Unavailable`}
        </Entry>
        <Entry icon={CpuIcon} label={gt`Model`}>
          {!connected
            ? gt`Unavailable`
            : catalogModel
              ? getTriggerDisplayModelName(catalogModel, selectedProvider?.driver)
              : model
                ? formatModelSlugName(model.model)
                : gt`Connecting…`}
        </Entry>
        {unavailable && (
          <Entry
            icon={Settings2Icon}
            label={gt`Configure providers`}
            onClick={() =>
              void navigate({
                to: "/settings/providers",
                search: { machine: threadRef.environmentId },
              })
            }
          >
            {gt`Choose Claude Code or Codex`}
          </Entry>
        )}
      </ThreadDetailsSection>
    ),
    workers: (
      <ThreadDetailsSection
        title={gt`Workers`}
        headingId="orchestrator-workers-heading"
        showHeading={false}
      >
        <Entry icon={UsersIcon} label={gt`Workers`} onClick={() => open("workers")}>
          {work
            ? gt`${{ count: byStatus("working") }} working · ${{ waiting: byStatus("waiting") }} waiting`
            : connected
              ? gt`Loading…`
              : gt`Unavailable`}
        </Entry>
        {work && (
          <Entry icon={ListChecksIcon} label={gt`Activity`} onClick={() => open("activity")}>
            {work.pendingReports
              ? gt`${{ count: work.pendingReports }} awaiting review`
              : gt`${{ count: byStatus("completed") }} completed`}
          </Entry>
        )}
      </ThreadDetailsSection>
    ),
    actions: (
      <ThreadDetailsSection
        title={gt`Actions`}
        headingId="orchestrator-actions-heading"
        showHeading={false}
      >
        <Entry
          icon={InboxIcon}
          label={gt`Actions`}
          onClick={() => open("actions")}
        >{gt`${{ pending }} pending · ${{ snoozed }} snoozed`}</Entry>
      </ThreadDetailsSection>
    ),
    goals: (
      <ThreadDetailsSection
        title={gt`Goals`}
        headingId="orchestrator-goals-heading"
        showHeading={false}
      >
        <Entry icon={TargetIcon} label={gt`Goals`} onClick={() => open("goals")}>
          {total
            ? gt`${{ count: activeGoals.size }} active · ${{ met }}/${{ total }} checks`
            : gt`${{ count: activeGoals.size }} active`}
        </Entry>
      </ThreadDetailsSection>
    ),
    sideChats: (
      <ThreadDetailsSection
        title={gt`Side chats`}
        headingId="orchestrator-side-chats-heading"
        showHeading={false}
      >
        <Entry
          icon={MessageSquareTextIcon}
          label={gt`Side chats`}
          onClick={() => open("side-chat")}
        >
          {chats.length || gt`Start a side chat`}
        </Entry>
      </ThreadDetailsSection>
    ),
    tasks: tasks ? <ThreadDetailsTasks plan={tasks} compact={density !== "full"} /> : null,
    usage:
      model && master?.serverConfig ? (
        <ThreadDetailsUsage
          environmentId={threadRef.environmentId}
          providerInstanceId={model.instanceId}
          model={model.model}
          providers={providers ?? []}
          sources={master.serverConfig.usageLimitSources ?? []}
        />
      ) : null,
    context: context ? <ThreadDetailsContext usage={context} /> : null,
    automation: (
      <ThreadDetailsSection
        title={gt`Automation`}
        headingId="orchestrator-automation-heading"
        showHeading={false}
      >
        {state.automationPause !== null && (
          <Entry icon={PauseCircleIcon} label={gt`Status`}>
            {gt`Paused`}
          </Entry>
        )}
        {usage ? (
          <>
            <Entry icon={GaugeIcon} label={gt`Wakes · 60 min`}>
              {usage.hourLimit === null
                ? gt`${{ count: usage.hourCount }} · Unlimited`
                : gt`${{ count: usage.hourCount }} of ${{ limit: usage.hourLimit }}`}
            </Entry>
            <Entry icon={GaugeIcon} label={gt`Wakes · 24 h`}>
              {usage.dayLimit === null
                ? gt`${{ count: usage.dayCount }} · Unlimited`
                : gt`${{ count: usage.dayCount }} of ${{ limit: usage.dayLimit }}`}
            </Entry>
            {latestWake && (
              <Entry
                icon={SlidersHorizontalIcon}
                label={
                  latestWake.status === "delivered"
                    ? gt`Tool calls this wake`
                    : gt`Tool calls last wake`
                }
              >
                {latestWake.status === "delivered" && budget?.maxToolCallsPerRun != null
                  ? gt`${{ count: latestWake.toolCalls }} of ${{ limit: budget.maxToolCallsPerRun }}`
                  : latestWake.toolCalls}
              </Entry>
            )}
            {usage.nextSlot && (
              <Entry
                icon={PauseCircleIcon}
                label={usage.nextSlot.limitKind === "hourly" ? gt`Hourly limit` : gt`Daily limit`}
              >
                {gt`Next slot ${{ time: new Date(usage.nextSlot.retryAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }) }}`}
              </Entry>
            )}
          </>
        ) : (
          budget && (
            <Entry icon={GaugeIcon} label={gt`Runs left`}>
              {budget.orchestratorRunsRemainingThisHour === null &&
              budget.orchestratorRunsRemainingToday === null
                ? gt`Unlimited`
                : budget.orchestratorRunsRemainingThisHour !== null &&
                    budget.orchestratorRunsRemainingToday !== null
                  ? gt`${{ hour: budget.orchestratorRunsRemainingThisHour }} / 60 min · ${{ day: budget.orchestratorRunsRemainingToday }} / 24 h`
                  : budget.orchestratorRunsRemainingThisHour !== null
                    ? gt`${{ hour: budget.orchestratorRunsRemainingThisHour }} / 60 min`
                    : gt`${{ day: budget.orchestratorRunsRemainingToday! }} / 24 h`}
            </Entry>
          )
        )}
        <Entry
          icon={Settings2Icon}
          label={spaceId ? gt`Automation limits` : gt`Root automation limits`}
          onClick={() => {
            close();
            void navigate({
              to: "/settings/spaces",
              search: spaceId ? { spaceId } : {},
              hash: spaceId ? "space-budgets" : "root-budgets",
            });
          }}
        />
      </ThreadDetailsSection>
    ),
  };
  return (
    <OrderedDetailsBlocks
      catalog={catalog}
      density={density}
      order={order.filter((id) => !hidden.has(id))}
      blocks={blocks}
      onMove={(from, to) => changeLayout({ from, to })}
    />
  );
}
