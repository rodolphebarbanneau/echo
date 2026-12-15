import {
  ECHO_RPC_METHODS as methods,
  type EnvironmentId,
  type FileLocation,
  type ProjectAccess,
  type ProjectId,
  type SpaceId,
} from "@echo/contracts";
import { FileIcon, FolderIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Spinner,
  Toggle,
  ToggleGroup,
  requestConfirmDialog,
  toastManager,
  useGT,
} from "../t3";
import {
  accessMode,
  grantUnavailable,
  locationLimit,
  locationProblem,
  prepareFileAccess,
  type AccessMode,
} from "./projectFileAccess";

type Props = {
  readonly target: { spaceId: SpaceId; environmentId: EnvironmentId; projectId: ProjectId };
  readonly project: string;
  readonly machine: string;
  readonly disabled: boolean;
};

const verdicts = {
  available: "Allowed",
  inaccessible: "No access",
  not_associated: "Not linked",
  absent: "Not found",
  unverifiable: "Could not verify",
} satisfies Record<ProjectAccess["orchestrator"]["status"], string>;

const accessLabels = {
  off: "Off",
  locations: "Specific files and folders",
  whole: "Whole project",
} satisfies Record<AccessMode, string>;

export function ProjectAccessButton({ target, project, machine, disabled }: Props) {
  const gt = useGT();
  const { rpc, mutate } = useEcho();
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<ProjectAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function close() {
    request.current?.abort();
    request.current = null;
    setOpen(false);
    setAccess(null);
    setError(null);
    setBusy(null);
  }

  async function inspect() {
    if (request.current) return;
    const operation = new AbortController();
    request.current = operation;
    setBusy("reading");
    setError(null);
    setAccess(null);
    try {
      const current = await rpc<ProjectAccess>(methods.spacesInspectAccess, target);
      if (!operation.signal.aborted) setAccess(current);
    } catch (cause) {
      if (!operation.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Could not check project access.");
    } finally {
      if (!operation.signal.aborted) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  async function save(change: NonNullable<ReturnType<typeof prepareFileAccess>>) {
    if (!access || request.current || disabled) return;
    const operation = new AbortController();
    request.current = operation;
    setBusy("saving");
    setError(null);
    try {
      const moved = access.approvedRoot && access.approvedRoot !== change.workspaceRoot;
      if (change.workspaceRoot && (change.policy.wholeProject || moved)) {
        const scope = change.policy.wholeProject
          ? "all eligible files"
          : "the selected files and folders";
        const approved = await requestConfirmDialog(
          `Allow this Space’s Orchestrator to read ${scope} in ${change.workspaceRoot} on ${machine}? Files may be sent to the configured AI provider.`,
        );
        if (!approved || operation.signal.aborted) return;
      }
      const result = await mutate<{ saved: boolean }>(methods.spacesSetFileAccess, {
        ...target,
        ...change,
      });
      if (!result.saved)
        throw new Error("Could not verify the change. Reload access and try again.");
      if (operation.signal.aborted) return;
      toastManager.add({
        type: "success",
        title: change.workspaceRoot ? "File access updated" : "File access turned off",
      });
      close();
    } catch (cause) {
      if (!operation.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Could not update file access.");
    } finally {
      if (!operation.signal.aborted) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          if (busy !== "saving") close();
          return;
        }
        setOpen(true);
        void inspect();
      }}
    >
      <DialogTrigger
        disabled={disabled}
        aria-label={gt`File access for ${project}`}
        render={<Button type="button" size="sm" variant="outline" />}
      >
        {gt`File access`}
      </DialogTrigger>
      <DialogPopup className="max-w-xl" showCloseButton={busy !== "saving"}>
        <DialogHeader>
          <DialogTitle>{gt`File access`}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {project} · {machine}
          </DialogDescription>
        </DialogHeader>
        {access ? (
          <AccessEditor
            access={access}
            target={target}
            disabled={disabled || busy !== null}
            save={save}
            reload={inspect}
            error={error}
          />
        ) : (
          <DialogPanel>
            {error ? (
              <div role="alert" className="flex items-center justify-between gap-2 text-sm">
                {error}
                <Button size="sm" variant="outline" onClick={() => void inspect()}>
                  Retry
                </Button>
              </div>
            ) : (
              <p role="status" className="flex items-center gap-2 text-sm">
                <Spinner /> Checking access…
              </p>
            )}
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function AccessEditor({
  access,
  target,
  save,
  reload,
  error,
  disabled,
}: {
  access: ProjectAccess;
  target: Props["target"];
  save: (change: NonNullable<ReturnType<typeof prepareFileAccess>>) => Promise<void>;
  reload: () => Promise<void>;
  error: string | null;
  disabled: boolean;
}) {
  const [mode, setMode] = useState<AccessMode>(() => accessMode(access.policy));
  const [locations, setLocations] = useState(access.policy.locations);
  const [path, setPath] = useState("");
  const [kind, setKind] = useState<FileLocation["kind"]>("file");
  const restriction = grantUnavailable(access);
  const issue = locationProblem(path, locations, access.workspaceRoot);
  const isDefault = access.source === "default";
  const moved =
    access.approvedRoot && access.workspaceRoot && access.approvedRoot !== access.workspaceRoot;
  const quickOff = prepareFileAccess(access, "off", locations, "");
  const change = prepareFileAccess(access, mode, locations, path);
  return (
    <>
      <DialogPanel className="text-sm">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
          <dt className="text-muted-foreground">Current folder</dt>
          <dd className="break-all font-mono">{access.workspaceRoot ?? "Unavailable"}</dd>
          {access.user.canManage && (
            <>
              <dt className="text-muted-foreground">Approved folder</dt>
              <dd className="break-all font-mono">
                {access.approvedRoot ?? (isDefault ? "Current linked folder (default)" : "None")}
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">Your workspace access</dt>
          <dd>
            {access.user.canManage ? "Manage access" : "View access"} ·{" "}
            {access.user.canOperate ? "Can run work" : "Cannot run work"} ·{" "}
            {access.user.canReadFiles ? "Can read files" : "Cannot read files"}
          </dd>
          <dt className="text-muted-foreground">Machine</dt>
          <dd>
            {access.machine.connected ? "Connected" : "Disconnected"} ·{" "}
            {access.machine.canInspect ? "Can inspect projects" : "Cannot inspect projects"} ·{" "}
            {!access.machine.canReadFiles
              ? "Cannot read files"
              : access.machine.fileReaderAvailable
                ? "Can read files"
                : "Verified file reads unavailable"}
          </dd>
        </dl>
        {moved && (
          <p role="alert" className="text-xs text-warning">
            The project folder moved. Access stays blocked until you approve the new folder.
          </p>
        )}
        <AccessCheck
          access={access}
          target={target}
          disabled={disabled || !access.machine.fileReaderAvailable}
        />
        {access.user.canManage ? (
          <fieldset disabled={disabled} className="space-y-2">
            <legend className="font-medium">Allow this Space’s Orchestrator to read</legend>
            {isDefault && (
              <p className="text-xs text-muted-foreground">
                Read-only access is on by default for linked Projects on authorized machines. Turn
                it off or restrict it to specific files and folders below.
              </p>
            )}
            <Select
              value={mode}
              onValueChange={(value) => {
                if (value === "off" || value === "locations" || value === "whole") setMode(value);
              }}
            >
              <SelectTrigger aria-label="File access level" className="w-full">
                <SelectValue>{accessLabels[mode]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="off">{accessLabels.off}</SelectItem>
                <SelectItem value="locations" disabled={!!restriction}>
                  {accessLabels.locations}
                </SelectItem>
                <SelectItem value="whole" disabled={!!restriction}>
                  {accessLabels.whole}
                </SelectItem>
              </SelectPopup>
            </Select>
            {mode === "locations" && (
              <fieldset disabled={!!restriction} className="space-y-2">
                <ul className="max-h-36 divide-y divide-border overflow-y-auto">
                  {locations.map((item) => (
                    <li key={item.path} className="flex items-center gap-2 py-1">
                      {item.kind === "folder" ? (
                        <FolderIcon aria-label="Folder" className="size-4 shrink-0" />
                      ) : (
                        <FileIcon aria-label="File" className="size-4 shrink-0" />
                      )}
                      <code className="min-w-0 flex-1 break-all text-xs">{item.path}</code>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Remove ${item.path}`}
                        onClick={() =>
                          setLocations(locations.filter((location) => location.path !== item.path))
                        }
                      >
                        <XIcon />
                      </Button>
                    </li>
                  ))}
                </ul>
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (disabled || restriction || issue) return;
                    setLocations([...locations, { path, kind }]);
                    setPath("");
                  }}
                >
                  <ToggleGroup
                    variant="segmented"
                    aria-label="Location type"
                    value={[kind]}
                    onValueChange={([next]) => {
                      if (next === "folder" || next === "file") setKind(next);
                    }}
                  >
                    <Toggle value="file" size="segmented" variant="segmented">
                      File
                    </Toggle>
                    <Toggle value="folder" size="segmented" variant="segmented">
                      Folder
                    </Toggle>
                  </ToggleGroup>
                  <Input
                    size="sm"
                    className="min-w-28 flex-1"
                    aria-label="Relative path"
                    placeholder={kind === "file" ? "src/main.ts" : "src"}
                    maxLength={512}
                    value={path}
                    onChange={(event) => setPath(event.target.value)}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    type="submit"
                    disabled={!!issue || !!restriction}
                  >
                    Add
                  </Button>
                </form>
                <p className="text-xs text-muted-foreground">
                  {(path || locations.length >= locationLimit) && issue
                    ? issue
                    : `${locations.length} of ${locationLimit} locations. Folders include their contents and subfolders.`}
                </p>
              </fieldset>
            )}
            {mode !== "off" && (
              <p className="text-xs text-muted-foreground">
                Files may be sent to the configured AI provider. Protected paths remain excluded.
              </p>
            )}
          </fieldset>
        ) : null}
        {restriction && restriction !== access.orchestrator.reason && (
          <p className="text-xs text-muted-foreground">{restriction}</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button
          className="sm:mr-auto"
          variant="ghost"
          disabled={disabled}
          onClick={() => void reload()}
        >
          Reload access
        </Button>
        <DialogClose
          render={
            <Button variant="outline" disabled={disabled}>
              {access.user.canManage ? "Cancel" : "Done"}
            </Button>
          }
        />
        {access.user.canManage && quickOff && mode !== "off" && (
          <Button variant="outline" disabled={disabled} onClick={() => void save(quickOff)}>
            Turn off access
          </Button>
        )}
        {access.user.canManage && (
          <Button disabled={!change || disabled} onClick={() => change && void save(change)}>
            {mode === "off" && accessMode(access.policy) !== "off"
              ? "Turn off access"
              : "Save access"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function AccessCheck({
  access,
  target,
  disabled,
}: {
  access: ProjectAccess;
  target: Props["target"];
  disabled: boolean;
}) {
  const { rpc } = useEcho();
  const [path, setPath] = useState("");
  const [result, setResult] = useState<ProjectAccess["orchestrator"] | null>(null);
  const [checking, setChecking] = useState(false);
  const verdict = result ?? access.orchestrator;
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="font-medium">
        Orchestrator ·{" "}
        {result ? "Path" : access.source === "default" ? "Default access" : "Saved access"} ·{" "}
        {verdicts[verdict.status]}
      </p>
      <p className="text-xs text-muted-foreground" role="status">
        {verdict.reason}
      </p>
      <form
        className="flex gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (checking || !path || disabled) return;
          setChecking(true);
          try {
            const current = await rpc<ProjectAccess>(methods.spacesInspectAccess, {
              ...target,
              relativePath: path,
            });
            setResult(current.orchestrator);
          } catch {
            setResult({
              status: "unverifiable",
              reason: "Could not check that path. Retry or reload access.",
            });
          } finally {
            setChecking(false);
          }
        }}
      >
        <Input
          size="sm"
          aria-label="Check a project file"
          placeholder="Check a path against saved access"
          maxLength={512}
          value={path}
          disabled={checking || disabled}
          onChange={(event) => {
            setPath(event.target.value);
            setResult(null);
          }}
        />
        <Button size="sm" variant="outline" type="submit" disabled={checking || disabled || !path}>
          {checking ? <Spinner /> : "Check path"}
        </Button>
      </form>
    </div>
  );
}
