import { selectSpacePolicy } from "@echo/client/state/policy";
import {
  ECHO_RPC_METHODS,
  scopedThreadIdentityKey,
  type RuntimeMode,
  type SpaceId,
  type SpacePolicy,
  type SpacePolicyPatch,
} from "@echo/contracts";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { ShieldCheckIcon } from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
  requestConfirmDialog,
  runtimeModeConfig,
  toastManager,
  useEnvironmentScopeDenied,
  useGT,
  useMessages,
  useQuietThreadShells,
} from "../t3";
import { useOrchestratorWork } from "./useOrchestratorWork";
import { useWorkerModeOptions, WorkerModeSelect } from "./WorkerModeSelect";
import {
  editableWorker,
  permissionChanges,
  permissionKey,
  withSavedMode,
  type SavedWorkerMode,
  type Worker,
} from "./workerPermissions";

/** Root routes work to individual Spaces. Never silently apply a choice to the whole workspace. */
export function OrchestratorPermissions({
  spaceId,
  settings = false,
}: {
  readonly spaceId: SpaceId | null;
  readonly settings?: boolean;
}) {
  const gt = useGT();
  const { activeHostEnvironmentId } = useEcho();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {settings ? (
        <DialogTrigger
          render={<Button type="button" size="sm" variant="outline" className="my-2" />}
        >
          <ShieldCheckIcon aria-hidden className="size-3.5" />
          {gt`Manage existing workers`}
        </DialogTrigger>
      ) : (
        <DialogTrigger
          aria-label={gt`Orchestrator permissions`}
          title={gt`Orchestrator permissions`}
          render={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="@max-[46rem]/orchestrator-header:size-8 @max-[46rem]/orchestrator-header:p-0"
            />
          }
        >
          <ShieldCheckIcon aria-hidden className="size-4" />
          <span className="hidden @min-[46rem]/orchestrator-header:inline">{gt`Permissions`}</span>
        </DialogTrigger>
      )}
      {open && (
        <PermissionsDialog
          key={JSON.stringify([activeHostEnvironmentId, spaceId])}
          spaceId={spaceId}
        />
      )}
    </Dialog>
  );
}

function PermissionsDialog({ spaceId }: { readonly spaceId: SpaceId | null }) {
  const gt = useGT();
  const { state } = useEcho();
  const spaces = [...state.spaces.values()].filter((space) => space.status === "active");
  const [selected, setSelected] = useState<SpaceId | null>(
    spaceId ?? (spaces.length === 1 ? spaces[0]!.id : null),
  );
  const current = spaces.find((space) => space.id === selected);
  const [busy, setBusy] = useState(false);
  return (
    <DialogPopup className="max-w-lg">
      <DialogHeader>
        <DialogTitle>{gt`Orchestrator permissions`}</DialogTitle>
        <DialogDescription>
          {!current || spaceId === null
            ? gt`Root delegates work to each Space. Choose a Space to change how its Orchestrator and workers act.`
            : gt`The Orchestrator coordinates work in ${current.name} through Echo. Workers run commands and edit files on their own machines.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {spaceId === null && spaces.length > 0 && (
          <Select
            value={current?.id ?? null}
            disabled={busy}
            onValueChange={(id) => setSelected(id)}
          >
            <SelectTrigger aria-label={gt`Space`} className="w-full">
              <SelectValue placeholder={gt`Choose a Space`}>{current?.name}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {spaces.map((space) => (
                <SelectItem key={space.id} value={space.id}>
                  {space.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        {current ? (
          <SpacePermissions key={current.id} spaceId={current.id} busy={busy} setBusy={setBusy} />
        ) : spaces.length === 0 || spaceId !== null ? (
          <p className="text-sm text-muted-foreground">{gt`Create or restore a Space to manage worker permissions.`}</p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        {busy && <Spinner size="sm" />}
        <DialogClose disabled={busy} render={<Button type="button" />}>{gt`Done`}</DialogClose>
      </DialogFooter>
    </DialogPopup>
  );
}

function SpacePermissions({
  spaceId,
  busy,
  setBusy,
}: {
  readonly spaceId: SpaceId;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { state, activeHostEnvironmentId, mutate } = useEcho();
  const denied = useEnvironmentScopeDenied(activeHostEnvironmentId, AuthSettingsWriteScope);
  const { work, error } = useOrchestratorWork(spaceId, false);
  const modeOptions = useWorkerModeOptions();
  const shells = useQuietThreadShells();
  const [savedPolicy, setSavedPolicy] = useState<SpacePolicy | null>(null);
  const [savedModes, setSavedModes] = useState<ReadonlyMap<string, SavedWorkerMode>>(
    () => new Map(),
  );
  const synced = selectSpacePolicy(state, spaceId);
  const policy =
    synced && savedPolicy && savedPolicy.updatedAt > synced.updatedAt ? savedPolicy : synced;
  if (!policy) return <Spinner size="sm" />;

  const offline = state.status !== "connected" || state.error !== null;
  const disabled = denied || offline || busy;
  const save = async (patch: SpacePolicyPatch) => {
    if (disabled) return;
    setBusy(true);
    try {
      setSavedPolicy(await mutate<SpacePolicy>(ECHO_RPC_METHODS.policyUpdate, { spaceId, patch }));
    } catch (reason) {
      toastManager.add({
        type: "error",
        title: gt`Couldn’t save permissions`,
        description: String(reason),
      });
    } finally {
      setBusy(false);
    }
  };
  const visible = (work?.workers ?? []).filter(
    (worker) => worker.spaceId === spaceId && !worker.settled,
  );
  const workers = visible.map((worker) => withSavedMode(worker, savedModes));
  const providerIds = new Map(
    shells.map((shell) => [
      scopedThreadIdentityKey(shell.environmentId, shell.id),
      shell.modelSelection.instanceId,
    ]),
  );
  const choices = new Map(
    workers.filter(editableWorker).map((worker) => {
      const provider = providerIds.get(
        scopedThreadIdentityKey(worker.environmentId, worker.threadId),
      );
      return [permissionKey(worker), modeOptions(policy, worker, provider)] as const;
    }),
  );
  const optionFor = (worker: Worker, mode: RuntimeMode) =>
    choices.get(permissionKey(worker))?.find((option) => option.mode === mode);
  const allowed = (worker: Worker, mode: RuntimeMode) =>
    optionFor(worker, mode)?.disabled === false;
  const changes = permissionChanges(workers, policy.threadRuntimeMode, allowed);
  const skipped = workers.filter(
    (worker) =>
      editableWorker(worker) &&
      worker.runtimeMode !== policy.threadRuntimeMode &&
      !allowed(worker, policy.threadRuntimeMode),
  );
  const skippedNote = skipped.length
    ? gt`The default is unavailable for these workers. Their permissions will stay unchanged.` +
      " " +
      skipped.map((worker) => worker.title).join(", ")
    : "";
  const apply = async (targets: readonly Worker[], mode: RuntimeMode, bulk = false) => {
    const updates = permissionChanges(targets, mode, allowed);
    if (disabled || !updates.length) return;
    setBusy(true);
    try {
      if (bulk) {
        const label = messages(runtimeModeConfig[mode].label);
        const count = updates.length;
        const name = state.spaces.get(spaceId)?.name;
        const question =
          mode === "full-access"
            ? gt`Give full access to ${count} current workers in “${name}”? They can run commands and change files without asking you.`
            : gt`Set permissions to “${label}” for ${count} current workers in “${name}”?`;
        const unverified = updates.some(({ worker }) => optionFor(worker, mode)?.unverified);
        const warning = unverified
          ? gt`Some machine or provider limits are unknown. A machine may reject this change or a provider may use Supervised.`
          : "";
        if (
          !(await requestConfirmDialog(
            [question, skippedNote, warning].filter(Boolean).join("\n\n"),
          ))
        )
          return;
      }
      const errors = [];
      for (const { worker, payload } of updates) {
        try {
          await mutate(ECHO_RPC_METHODS.orchestratorSetWorkerRuntimeMode, payload);
          setSavedModes((previous) =>
            new Map(previous).set(permissionKey(worker), {
              updatedAt: worker.updatedAt,
              runtimeMode: mode,
            }),
          );
        } catch (reason) {
          errors.push(`${worker.title}: ${String(reason)}`);
        }
      }
      if (errors.length) {
        const count = errors.length;
        toastManager.add({
          type: "error",
          title:
            count === 1
              ? gt`Couldn’t change worker permissions`
              : gt`Couldn’t change permissions for ${count} workers`,
          description: errors[0],
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {disabled && !busy && (
        <p className="text-xs text-muted-foreground">
          {offline
            ? gt`Reconnect to change permissions.`
            : gt`You need permission to edit workspace settings.`}
        </p>
      )}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium">{gt`Automate routine worker tasks`}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {policy.handleSmallThings
              ? gt`The Orchestrator can start workers, follow up, answer routine questions and archive completed work.`
              : gt`Approve each launch, follow-up, routine answer and archive in Actions.`}
          </p>
        </div>
        <Switch
          aria-label={gt`Automate routine worker tasks`}
          checked={policy.handleSmallThings}
          disabled={disabled}
          onCheckedChange={(handleSmallThings) => void save({ handleSmallThings })}
        />
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-40 flex-1">
          <h3 className="text-sm font-medium">{gt`New worker permissions`}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {gt`Includes automated reviews. Supervised browser tasks and isolated helpers always ask.`}
          </p>
        </div>
        <WorkerModeSelect
          modes={modeOptions(policy)}
          value={policy.threadRuntimeMode}
          policy={policy}
          disabled={disabled}
          onChange={(threadRuntimeMode) => void save({ threadRuntimeMode })}
        />
      </div>
      <div className="space-y-2 border-t border-border pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{gt`Existing workers`}</h3>
          {changes.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void apply(workers, policy.threadRuntimeMode, true)}
            >
              {gt`Apply default to ${changes.length}`}
            </Button>
          )}
        </div>
        {!work ? (
          error || offline ? (
            <p className="text-xs text-muted-foreground">{gt`Workers are unavailable.`}</p>
          ) : (
            <Spinner size="sm" />
          )
        ) : workers.length === 0 ? (
          <p className="text-xs text-muted-foreground">{gt`No current workers in this Space.`}</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">{gt`Machine and provider limits still apply. Changing a mode never answers an open request.`}</p>
            {skippedNote && (
              <p className="text-xs wrap-anywhere text-warning-foreground">{skippedNote}</p>
            )}
            {workers.map((worker) => (
              <div
                key={permissionKey(worker)}
                className="flex flex-wrap items-center justify-between gap-2 py-1"
              >
                <div className="min-w-28 flex-1">
                  <p className="text-sm wrap-anywhere">{worker.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {state.environments.get(worker.environmentId)?.name}
                  </p>
                </div>
                {editableWorker(worker) ? (
                  <WorkerModeSelect
                    modes={choices.get(permissionKey(worker))!}
                    value={worker.runtimeMode}
                    worker={worker}
                    policy={policy}
                    disabled={disabled}
                    onChange={(mode) => void apply([worker], mode)}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {worker.status === "offline"
                      ? gt`Offline`
                      : worker.runtimeMode
                        ? messages(runtimeModeConfig[worker.runtimeMode].label)
                        : gt`Unavailable`}
                  </span>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </>
  );
}
