import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  AlertTriangleIcon,
  PauseCircleIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useEcho } from "../EchoProvider";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SharedTooltipTrigger,
  Spinner,
  cn,
  toastManager,
  useEnvironmentScope,
  useGT,
} from "../t3";
import {
  automationErrorTitle,
  canOperateAutomation,
  executeAutomationControl,
  resolveVisibleAutomationIssue,
  useAutomationControlStore,
  type AutomationIssue,
  type AutomationOperation,
} from "./automationControl";

export function useCanOperateAutomation(): boolean {
  const { state, activeHostEnvironmentId } = useEcho();
  const nativeCanOperate = useEnvironmentScope(
    activeHostEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  return canOperateAutomation(state, nativeCanOperate);
}

function useAutomationControl() {
  const { state, status, mutate, activeHostEnvironmentId } = useEcho();
  const canOperate = useCanOperateAutomation();
  const storeHostId = useAutomationControlStore((s) => s.hostEnvironmentId);
  const storePending = useAutomationControlStore((s) => s.pending);
  const storeIssue = useAutomationControlStore((s) => s.issue);
  const storeStopConfirmOpen = useAutomationControlStore((s) => s.stopConfirmOpen);

  const hostMatches = storeHostId === activeHostEnvironmentId;
  const isPaused = state.automationPause !== null;
  const offline = status !== "connected";
  const pending = hostMatches ? storePending : null;
  const visibleIssue = resolveVisibleAutomationIssue(
    hostMatches ? storeIssue : null,
    state.automationPause,
  );
  const stopConfirmOpen = hostMatches && storeStopConfirmOpen && canOperate;

  const run = (operation: AutomationOperation) => {
    if (!canOperate || offline) return Promise.resolve(false);
    return executeAutomationControl({
      hostEnvironmentId: activeHostEnvironmentId,
      operation,
      pauseId: state.automationPause,
      mutate,
      notify: (toast) => {
        toastManager.add(toast);
      },
    });
  };

  const requestStopConfirm = () => {
    if (!canOperate || offline || pending !== null) return;
    useAutomationControlStore.getState().requestStopConfirm(activeHostEnvironmentId);
  };

  const closeStopConfirm = () => {
    useAutomationControlStore.getState().closeStopConfirm();
  };

  const clearIssue = () => {
    useAutomationControlStore.getState().clearIssue();
  };

  return {
    hydrated: state.hydrated,
    isPaused,
    canOperate,
    offline,
    pending,
    visibleIssue,
    stopConfirmOpen,
    pause: () => void run("pause"),
    resume: () => void run("resume"),
    stopNow: () => void run("stop"),
    retryOperation: (operation: AutomationOperation) => void run(operation),
    requestStopConfirm,
    closeStopConfirm,
    clearIssue,
  };
}

interface AutomationMenuProps {
  readonly isPaused: boolean;
  readonly offline: boolean;
  readonly pending: AutomationOperation | null;
  readonly visibleIssue: AutomationIssue | null;
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly onRequestStop: () => void;
  readonly onRetryStop: () => void;
}

function AutomationMenuContent({
  isPaused,
  offline,
  pending,
  visibleIssue,
  onPause,
  onResume,
  onRequestStop,
  onRetryStop,
}: AutomationMenuProps) {
  const gt = useGT();
  const busy = pending !== null;
  const disabled = offline || busy;

  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>{gt`Workspace automation`}</MenuGroupLabel>
        {isPaused ? (
          <MenuItem
            data-echo-automation-action="resume"
            disabled={disabled}
            onClick={onResume}
            className="items-start py-1.5"
          >
            <PlayIcon className="mt-0.5 size-3.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {pending === "resume" ? gt`Resuming automation…` : gt`Resume automation`}
              </div>
              <p className="text-xs leading-snug text-muted-foreground">
                {gt`Let Echo start scheduled and queued work across Root and all Spaces.`}
              </p>
            </div>
          </MenuItem>
        ) : (
          <MenuItem
            data-echo-automation-action="pause"
            disabled={disabled}
            onClick={onPause}
            className="items-start py-1.5"
          >
            <PauseIcon className="mt-0.5 size-3.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {pending === "pause" ? gt`Pausing automation…` : gt`Pause automation`}
              </div>
              <p className="text-xs leading-snug text-muted-foreground">
                {gt`Hold new work across Root and all Spaces. Turns already queued in threads can still run.`}
              </p>
            </div>
          </MenuItem>
        )}
        <MenuItem
          data-echo-automation-action="stop"
          variant="destructive"
          disabled={disabled}
          onClick={onRequestStop}
          className="items-start py-1.5"
        >
          <SquareIcon className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">
              {pending === "stop" ? gt`Stopping automation…` : gt`Stop all…`}
            </div>
            <p className="text-xs leading-snug text-muted-foreground">
              {isPaused
                ? gt`Interrupt any still-running Orchestrators and Echo-managed workers.`
                : gt`Pause automation and interrupt running Orchestrators and Echo-managed workers.`}
            </p>
          </div>
        </MenuItem>
      </MenuGroup>
      {visibleIssue?.kind === "stop_partial" ? (
        <>
          <MenuSeparator />
          <MenuItem
            data-echo-automation-action="retry-stop"
            variant="destructive"
            disabled={disabled}
            onClick={onRetryStop}
          >
            <RefreshCwIcon className="size-3.5 shrink-0" />
            <span>{gt`Retry stop all`}</span>
          </MenuItem>
        </>
      ) : null}
      {offline ? (
        <>
          <MenuSeparator />
          <p className="px-2 py-1 text-xs text-muted-foreground">
            {gt`Reconnect to change automation.`}
          </p>
        </>
      ) : null}
    </>
  );
}

/** Controlled presentation of the Root/Space Orchestrator header automation menu. */
export function AutomationHeaderControlView({
  isPaused,
  offline,
  pending,
  visibleIssue,
  onPause,
  onResume,
  onRequestStop,
  onRetryStop,
}: AutomationMenuProps) {
  const gt = useGT();
  const busy = pending !== null;
  const label =
    pending === "pause"
      ? gt`Pausing…`
      : pending === "resume"
        ? gt`Resuming…`
        : pending === "stop"
          ? gt`Stopping…`
          : isPaused
            ? gt`Paused`
            : gt`Pause`;
  const tooltip = isPaused
    ? gt`Automation paused. Open automation controls`
    : gt`Pause or stop workspace automation`;

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                size="sm"
                variant="ghost"
                data-echo-automation-control=""
                data-echo-automation-paused={isPaused ? "true" : undefined}
                aria-label={tooltip}
                disabled={busy}
                className={cn(
                  "shrink-0 [-webkit-app-region:no-drag]",
                  isPaused && "text-warning-foreground hover:text-warning-foreground",
                )}
              />
            }
          />
        }
        label={tooltip}
        side="bottom"
      >
        {busy ? <Spinner size="xs" /> : <PauseCircleIcon aria-hidden className="size-4" />}
        <span
          className={cn(
            "hidden",
            isPaused
              ? "@min-[36rem]/orchestrator-header:inline"
              : "@min-[40rem]/orchestrator-header:inline",
          )}
        >
          {label}
        </span>
      </SharedTooltipTrigger>
      <MenuPopup align="end" side="bottom" sideOffset={6} className="w-76">
        <AutomationMenuContent
          isPaused={isPaused}
          offline={offline}
          pending={pending}
          visibleIssue={visibleIssue}
          onPause={onPause}
          onResume={onResume}
          onRequestStop={onRequestStop}
          onRetryStop={onRetryStop}
        />
      </MenuPopup>
    </Menu>
  );
}

/** Dedicated native automation control mounted in Root and Space Orchestrator headers. */
export function AutomationHeaderControl() {
  const control = useAutomationControl();
  if (!control.hydrated || !control.canOperate) return null;
  return (
    <AutomationHeaderControlView
      isPaused={control.isPaused}
      offline={control.offline}
      pending={control.pending}
      visibleIssue={control.visibleIssue}
      onPause={control.pause}
      onResume={control.resume}
      onRequestStop={control.requestStopConfirm}
      onRetryStop={control.stopNow}
    />
  );
}

/** Compact native automation menu button anchored on the sidebar Orchestrator card. */
export function AutomationSidebarCardControl({
  className,
}: {
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const control = useAutomationControl();
  if (!control.hydrated || !control.canOperate) return null;
  const busy = control.pending !== null;
  const label = control.isPaused
    ? gt`Automation paused. Open automation controls`
    : gt`Pause or stop workspace automation`;

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                disabled={busy}
                data-sidebar-action-for="orchestrator"
                data-echo-sidebar-automation=""
                aria-label={label}
                className={cn(
                  className,
                  control.isPaused
                    ? "opacity-100 text-warning-foreground hover:text-warning-foreground"
                    : "opacity-55 hover:opacity-100",
                )}
              />
            }
          />
        }
        label={label}
        side="right"
      >
        {busy ? <Spinner size="xs" /> : <PauseCircleIcon aria-hidden className="size-3.5" />}
      </SharedTooltipTrigger>
      <MenuPopup align="start" side="bottom" sideOffset={4} className="w-72">
        <AutomationMenuContent
          isPaused={control.isPaused}
          offline={control.offline}
          pending={control.pending}
          visibleIssue={control.visibleIssue}
          onPause={control.pause}
          onResume={control.resume}
          onRequestStop={control.requestStopConfirm}
          onRetryStop={control.stopNow}
        />
      </MenuPopup>
    </Menu>
  );
}

/** Compact automation controls inside EchoCornerMenu (workspace menu for Orbit, Boards, and threads). */
export function AutomationWorkspaceMenuItems() {
  const gt = useGT();
  const control = useAutomationControl();
  if (!control.hydrated || !control.canOperate) return null;
  const busy = control.pending !== null;
  const disabled = control.offline || busy;

  return (
    <>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>
          {control.isPaused ? gt`Automation · Paused` : gt`Automation`}
        </MenuGroupLabel>
        {control.isPaused ? (
          <MenuItem
            data-echo-workspace-automation="resume"
            disabled={disabled}
            onClick={control.resume}
          >
            <PlayIcon className="size-3.5" />
            <span className="flex-1 truncate">
              {control.pending === "resume" ? gt`Resuming automation…` : gt`Resume automation`}
            </span>
          </MenuItem>
        ) : (
          <MenuItem
            data-echo-workspace-automation="pause"
            disabled={disabled}
            onClick={control.pause}
          >
            <PauseIcon className="size-3.5" />
            <span className="flex-1 truncate">
              {control.pending === "pause" ? gt`Pausing automation…` : gt`Pause automation`}
            </span>
          </MenuItem>
        )}
        <MenuItem
          data-echo-workspace-automation="stop"
          variant="destructive"
          disabled={disabled}
          onClick={control.requestStopConfirm}
        >
          <SquareIcon className="size-3.5" />
          <span className="flex-1 truncate">
            {control.pending === "stop" ? gt`Stopping automation…` : gt`Stop all…`}
          </span>
        </MenuItem>
        {control.visibleIssue?.kind === "stop_partial" ? (
          <MenuItem
            data-echo-workspace-automation="retry-stop"
            variant="destructive"
            disabled={disabled}
            onClick={control.stopNow}
          >
            <RefreshCwIcon className="size-3.5" />
            <span className="flex-1 truncate">{gt`Retry stop all`}</span>
          </MenuItem>
        ) : null}
      </MenuGroup>
    </>
  );
}

export interface AutomationStatusBannerViewProps {
  readonly isPaused: boolean;
  readonly canOperate: boolean;
  readonly offline: boolean;
  readonly pending: AutomationOperation | null;
  readonly visibleIssue: AutomationIssue | null;
  readonly onResume: () => void;
  readonly onRequestStop: () => void;
  readonly onRetryOperation: (operation: AutomationOperation) => void;
  readonly onDismissIssue: () => void;
}

/** Persistent slim status bar for paused automation, stop-all failures, and retry actions. */
export function AutomationStatusBannerView({
  isPaused,
  canOperate,
  offline,
  pending,
  visibleIssue,
  onResume,
  onRequestStop,
  onRetryOperation,
  onDismissIssue,
}: AutomationStatusBannerViewProps) {
  const gt = useGT();
  const busy = pending !== null;

  if (!isPaused && !visibleIssue && pending !== "stop") return null;

  if (visibleIssue?.kind === "stop_partial") {
    const failedCount = visibleIssue.failures.length;
    const seen = new Map<string, number>();
    const failureItems = visibleIssue.failures.map((text) => {
      const count = (seen.get(text) ?? 0) + 1;
      seen.set(text, count);
      return { key: count === 1 ? text : `${text}#${count}`, text };
    });
    const headline =
      visibleIssue.interrupted > 0
        ? gt`Automation paused · Stopped ${visibleIssue.interrupted}, couldn’t stop ${failedCount}`
        : failedCount === 1
          ? gt`Automation paused · Couldn’t stop 1 item`
          : gt`Automation paused · Couldn’t stop ${failedCount} items`;
    return (
      <div
        role="alert"
        data-echo-automation-paused={isPaused ? "" : undefined}
        data-echo-automation-issue="stop_partial"
        className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-1.5 text-xs text-foreground"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <AlertTriangleIcon
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-destructive-foreground"
          />
          <div className="min-w-0 flex-1">
            <span className="font-medium text-destructive-foreground">{headline}</span>
            {failureItems.length === 1 ? (
              <span className="ml-1.5 text-muted-foreground">{failureItems[0]!.text}</span>
            ) : (
              <ul className="mt-1 max-h-24 list-disc space-y-0.5 overflow-y-auto pl-4 text-muted-foreground">
                {failureItems.map((item) => (
                  <li key={item.key} className="wrap-anywhere">
                    {item.text}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {canOperate ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={offline || busy}
              onClick={() => onRetryOperation("stop")}
            >
              {pending === "stop" ? <Spinner size="xs" /> : <RefreshCwIcon className="size-3" />}
              <span>{pending === "stop" ? gt`Stopping…` : gt`Retry stop all`}</span>
            </Button>
            {isPaused ? (
              <Button size="xs" variant="outline" disabled={offline || busy} onClick={onResume}>
                {pending === "resume" ? <Spinner size="xs" /> : <PlayIcon className="size-3" />}
                <span>{pending === "resume" ? gt`Resuming…` : gt`Resume`}</span>
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss failure notice`}
              onClick={onDismissIssue}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  if (visibleIssue?.kind === "error") {
    const headline = automationErrorTitle(visibleIssue.operation);
    const retrying = pending === visibleIssue.operation;
    return (
      <div
        role="alert"
        data-echo-automation-paused={isPaused ? "" : undefined}
        data-echo-automation-issue="error"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-1.5 text-xs text-foreground"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <AlertTriangleIcon
            aria-hidden
            className="size-3.5 shrink-0 text-destructive-foreground"
          />
          <div className="min-w-0">
            <span className="font-medium text-destructive-foreground">{headline}</span>
            <span className="ml-1.5 text-muted-foreground">{visibleIssue.message}</span>
            {isPaused && visibleIssue.operation !== "resume" ? (
              <span className="ml-1.5 text-warning-foreground">{gt`Automation is paused.`}</span>
            ) : null}
          </div>
        </div>
        {canOperate ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={offline || busy}
              onClick={() => onRetryOperation(visibleIssue.operation)}
            >
              {retrying ? <Spinner size="xs" /> : <RefreshCwIcon className="size-3" />}
              <span>{retrying ? gt`Retrying…` : gt`Retry`}</span>
            </Button>
            {isPaused && visibleIssue.operation !== "resume" ? (
              <Button size="xs" variant="outline" disabled={offline || busy} onClick={onResume}>
                {pending === "resume" ? <Spinner size="xs" /> : <PlayIcon className="size-3" />}
                <span>{pending === "resume" ? gt`Resuming…` : gt`Resume`}</span>
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss error`}
              onClick={onDismissIssue}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  if (pending === "stop" && !isPaused) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-echo-automation-stopping=""
        className="flex shrink-0 items-center gap-2 border-b border-warning/25 bg-warning-surface px-4 py-1.5 text-xs text-warning-foreground"
      >
        <Spinner size="xs" />
        <span>{gt`Stopping Echo automation across this workspace…`}</span>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-echo-automation-paused=""
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/25 bg-warning-surface px-4 py-1.5 text-xs text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <PauseCircleIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
        <div className="min-w-0">
          <span className="font-medium text-warning-foreground">{gt`Automation paused`}</span>
          <span className="ml-1.5 text-muted-foreground">
            {gt`Echo is holding new work. Turns already sent to threads can still run.`}
          </span>
        </div>
      </div>
      {canOperate ? (
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={offline || busy} onClick={onResume}>
            {pending === "resume" ? <Spinner size="xs" /> : <PlayIcon className="size-3" />}
            <span>{pending === "resume" ? gt`Resuming…` : gt`Resume`}</span>
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={offline || busy}
            onClick={onRequestStop}
          >
            {pending === "stop" ? <Spinner size="xs" /> : <SquareIcon className="size-3" />}
            <span>{pending === "stop" ? gt`Stopping…` : gt`Stop all`}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Echo-connected persistent slim paused status banner. */
export function AutomationStatusBanner() {
  const control = useAutomationControl();
  if (!control.hydrated && !control.isPaused && !control.visibleIssue) return null;
  return (
    <AutomationStatusBannerView
      isPaused={control.isPaused}
      canOperate={control.canOperate}
      offline={control.offline}
      pending={control.pending}
      visibleIssue={control.visibleIssue}
      onResume={control.resume}
      onRequestStop={control.requestStopConfirm}
      onRetryOperation={control.retryOperation}
      onDismissIssue={control.clearIssue}
    />
  );
}

/** Confirmation dialog for destructive Stop all automation. */
export function StopAllAutomationDialog({
  open,
  busy = false,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly busy?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Stop all automation in this workspace?`}</AlertDialogTitle>
          <AlertDialogDescription className="space-y-2">
            <span className="block">
              {gt`Pause Root and every Space. Stop running Orchestrators and Echo-managed workers. Cancel their queued Echo messages, including any instructions you sent through Echo. Changes already made will stay in place.`}
            </span>
            <span className="block">
              {gt`Automation stays paused until you resume it. Other conversations can keep running.`}
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose
            render={<Button variant="outline" disabled={busy}>{gt`Cancel`}</Button>}
          />
          <Button
            variant="destructive"
            disabled={busy}
            data-echo-confirm-stop-all=""
            onClick={onConfirm}
          >
            {busy ? <Spinner size="xs" /> : <SquareIcon className="size-3.5" />}
            <span>{busy ? gt`Stopping…` : gt`Stop all`}</span>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** Singleton dialog host mounted once inside OrchestratorPanel for every Stop all trigger. */
export function AutomationStopDialogHost() {
  const control = useAutomationControl();
  if (!control.stopConfirmOpen) return null;
  return (
    <StopAllAutomationDialog
      open={control.stopConfirmOpen}
      busy={control.pending === "stop"}
      onOpenChange={(open) => {
        if (!open) control.closeStopConfirm();
      }}
      onConfirm={() => {
        control.closeStopConfirm();
        control.stopNow();
      }}
    />
  );
}

/** Quiet composer-level cue inside live Orchestrator threads while workspace automation is paused. */
export function PausedComposerNotice() {
  const gt = useGT();
  const { state } = useEcho();
  if (state.automationPause === null) return null;
  return (
    <p
      role="status"
      data-echo-paused-composer-note=""
      className="shrink-0 px-4 pb-1.5 text-center text-xs text-warning-foreground"
    >
      {gt`Automation is paused. Messages here can inspect workspace state, but Echo won’t start or change work until you resume.`}
    </p>
  );
}
