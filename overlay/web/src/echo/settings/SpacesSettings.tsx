import { selectActiveSpaces } from "@echo/client/state/spaces";
import type { Space, SpaceId } from "@echo/contracts";
import { ECHO_RPC_METHODS as methods } from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, InfoIcon, Layers3Icon, LayersPlusIcon, Trash2Icon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { useEcho } from "../EchoProvider";
import { CreateSpaceDialog } from "../components/CreateSpaceDialog";
import { SpaceIcon } from "../components/SpaceIcon";
import { SpaceScopeMenu } from "../components/SpaceScopeMenu";
import { SpaceCounts } from "../sidebar/SidebarFields";
import { RootModelsSection } from "./RootModelsSection";
import { RootBudgetsSection } from "./RootBudgetsSection";
import { SpaceRulesSections } from "./SpaceRulesSections";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Alert,
  AlertDescription,
  Button,
  ITEM_ROW_CLASSNAME,
  Input,
  PageEmptyState,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SharedTooltipTrigger,
  Switch,
  Textarea,
  cn,
  requestConfirmDialog,
  toastManager,
  useGT,
} from "../t3";
import { SpaceAccentRow, SpaceIconRow } from "./SpaceAppearance";
import { LinkedProjects, SpaceBoards, type SpaceControls } from "./SpaceControls";

// Save fields independently so blurring an input doesn't disable or swallow
// the click on the next control. Like Projects, only commit the edited field.
function SpaceTextControl({
  field,
  space,
  busy,
  save,
}: SpaceControls & { field: "name" | "description" }) {
  const gt = useGT();
  const [saving, setSaving] = useState(false);
  const original = space[field];
  const commit = async (input: HTMLInputElement | HTMLTextAreaElement) => {
    const value = input.value.trim();
    if (field === "name" && !value) {
      input.value = original;
      toastManager.add({ type: "warning", title: gt`Space name cannot be empty` });
      return;
    }
    input.value = value;
    if (value === original || saving) return;
    setSaving(true);
    try {
      if (!(await save(methods.spacesUpdate, { spaceId: space.id, [field]: value }))) {
        input.value = original;
      }
    } finally {
      setSaving(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && event.currentTarget.value !== original) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.value = original;
      event.currentTarget.blur();
    } else if (event.key === "Enter" && (field === "name" || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };
  const props = {
    defaultValue: original,
    disabled: busy || saving,
    size: "sm" as const,
    className: "w-full sm:w-64",
    onKeyDown,
  };
  return field === "name" ? (
    <Input
      key={original}
      {...props}
      aria-label={gt`Space name`}
      onBlur={(e) => void commit(e.currentTarget)}
    />
  ) : (
    <Textarea
      key={original}
      {...props}
      rows={2}
      maxLength={4000}
      aria-label={gt`Space description`}
      placeholder={gt`Add a description`}
      onBlur={(e) => void commit(e.currentTarget)}
    />
  );
}

function SpaceDetails({ space, onDeleted }: { space: Space; onDeleted: () => void }) {
  const gt = useGT();
  const { mutate, status } = useEcho();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const archived = space.status === "archived";
  const busy = pending || status !== "connected";
  const write: SpaceControls["save"] = async (method, payload) => {
    if (status !== "connected") return false;
    try {
      await mutate(method, payload);
      return true;
    } catch (reason) {
      toastManager.add({
        type: "error",
        title: gt`Could not save your changes`,
        description: reason instanceof Error ? reason.message : String(reason),
      });
      return false;
    }
  };
  const save: SpaceControls["save"] = async (method, payload) => {
    if (busy || saving.current) return false;
    saving.current = true;
    setPending(true);
    try {
      return await write(method, payload);
    } finally {
      saving.current = false;
      setPending(false);
    }
  };
  const controls = { space, busy, save };
  const update = (patch: Partial<Pick<Space, "pinned" | "status">>) =>
    save(methods.spacesUpdate, { spaceId: space.id, ...patch });
  const leaveScope = () => {
    const scope = useSidebarScopeStore.getState();
    if (scope.activeSpaceId === space.id) scope.clearScope();
  };
  const created = new Date(space.createdAt).toLocaleDateString();
  const updated = new Date(space.updatedAt).toLocaleDateString();
  return (
    <div data-space-settings-id={space.id} className="flex min-w-0 flex-col gap-6">
      <Alert variant="info">
        <InfoIcon aria-hidden />
        <AlertDescription>
          {gt`The Master stores this space’s settings and Orchestrator thread. Linked projects stay on their own machines.`}
        </AlertDescription>
      </Alert>
      <SettingsSection id="spaces" title={gt`Space`} hideTitle>
        <SettingsRow
          title={gt`Name`}
          description={gt`The shared name for this space in the sidebar and Orbit.`}
          control={<SpaceTextControl {...controls} save={write} field="name" />}
        />
        <SpaceIconRow {...controls} />
        <SettingsRow
          title={gt`Pin`}
          description={gt`Pinned spaces come first in space pickers.`}
          control={
            <Switch
              disabled={busy}
              checked={space.pinned}
              aria-label={gt`Pin space`}
              onCheckedChange={(pinned) => void update({ pinned })}
            />
          }
        />
        <SettingsRow
          title={gt`Archive`}
          description={
            archived
              ? gt`Hidden from the sidebar and Orbit. Projects and threads are kept.`
              : gt`Hides the space from the sidebar and Orbit. Projects and threads are kept.`
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={async () => {
                if ((await update({ status: archived ? "active" : "archived" })) && !archived)
                  leaveScope();
              }}
            >
              {archived ? gt`Unarchive` : gt`Archive`}
            </Button>
          }
        />
      </SettingsSection>
      <SettingsSection
        title={gt`Details`}
        description={gt`Created ${created} · Updated ${updated}`}
        headerAction={
          !archived && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void navigate({
                  to: "/echo/spaces/$spaceId",
                  params: { spaceId: space.id },
                })
              }
            >
              {gt`Open Space`} <ChevronRightIcon />
            </Button>
          )
        }
      >
        <SettingsRow
          id="space-description"
          title={gt`Description`}
          description={gt`A short summary shown in the list of spaces.`}
          control={<SpaceTextControl {...controls} save={write} field="description" />}
        />
        <SpaceAccentRow {...controls} />
      </SettingsSection>
      <LinkedProjects {...controls} />
      <SpaceRulesSections spaceId={space.id} />
      <SpaceBoards {...controls} />
      <SettingsSection title={gt`Danger`}>
        <SettingsRow
          title={gt`Delete space`}
          description={gt`Permanently remove this Space, its goals, rules and boards. Native Projects, threads and checkouts are preserved.`}
          control={
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={busy}
              onClick={async () => {
                if (
                  !(await requestConfirmDialog(
                    gt`Permanently delete “${space.name}”, its goals, boards and policies? This cannot be undone. Your Projects and threads will remain.`,
                  ))
                )
                  return;
                if (await save(methods.spacesDelete, { spaceId: space.id })) {
                  leaveScope();
                  onDeleted();
                }
              }}
            >
              <Trash2Icon /> {gt`Delete space`}
            </Button>
          }
        />
      </SettingsSection>
    </div>
  );
}

function SpaceList({ spaces, open }: { spaces: readonly Space[]; open: (id: string) => void }) {
  const gt = useGT();
  const { state } = useEcho();
  const projects = new Map<SpaceId, number>();
  const goals = new Map<SpaceId, number>();
  for (const { spaceId } of state.members) {
    projects.set(spaceId, (projects.get(spaceId) ?? 0) + 1);
  }
  for (const { spaceId, status } of state.goals.values()) {
    if (status === "active") goals.set(spaceId, (goals.get(spaceId) ?? 0) + 1);
  }

  return (
    <SettingsSection id="spaces" title={gt`Your spaces`}>
      {spaces.map((space) => {
        const secondary = (
          <>
            {space.status === "archived" && gt`Archived · `}
            <SpaceCounts projects={projects.get(space.id) ?? 0} goals={goals.get(space.id) ?? 0} />
            {space.description && ` · ${space.description}`}
          </>
        );
        return (
          <button
            key={space.id}
            type="button"
            data-space-settings-choice={space.id}
            className={cn(
              ITEM_ROW_CLASSNAME,
              "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              "[content-visibility:auto] [contain-intrinsic-block-size:auto_44px]",
            )}
            onClick={() => open(space.id)}
          >
            <SpaceIcon space={space} />
            <span className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="min-w-0 truncate text-sm font-medium">{space.name}</span>
              <SharedTooltipTrigger
                render={<span className="min-w-16 flex-1 truncate text-xs text-muted-foreground" />}
                label={secondary}
              >
                {secondary}
              </SharedTooltipTrigger>
            </span>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        );
      })}
    </SettingsSection>
  );
}

function SpaceSettingsContent({ selectedId }: { selectedId: string | undefined }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { state, status } = useEcho();
  const [create, setCreate] = useState(false);
  const hash = useLocation({ select: (location) => location.hash });
  const archived = [...state.spaces.values()]
    .filter((space) => space.status === "archived")
    .sort((a, b) => a.name.localeCompare(b.name));
  const spaces = [...selectActiveSpaces(state), ...archived];
  const selected = selectedId ? spaces.find((space) => space.id === selectedId) : null;

  // The native settings router retains the user's Project and machine for
  // other pages. Spaces are scoped only by the active Master and Space ID.
  const open = (spaceId?: string) =>
    void navigate({
      to: "/settings/spaces",
      search: { spaceId },
      hash: spaceId && hash.startsWith("space-") ? hash : "",
      replace: true,
    });
  return (
    <>
      <p className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 text-sm text-muted-foreground sm:px-4">
        <span className="shrink-0">{gt`Applying settings for`}</span>
        <SpaceScopeMenu
          spaces={spaces}
          selected={selected}
          onSelect={open}
          onSelectAll={() => open()}
        />
      </p>
      {selected ? (
        <SpaceDetails key={selected.id} space={selected} onDeleted={() => open()} />
      ) : (
        <div className="flex flex-1 flex-col justify-center gap-4">
          <PageEmptyState
            icon={<Layers3Icon />}
            title={
              selectedId
                ? gt`This space is no longer available`
                : spaces.length
                  ? gt`Choose a space`
                  : gt`No spaces yet`
            }
            description={
              spaces.length
                ? gt`Choose a space to manage its name, icon, projects, rules and boards.`
                : gt`Create a space to organize projects, goals and conversations.`
            }
          >
            <Button
              size="sm"
              variant="outline"
              disabled={status !== "connected"}
              onClick={() => setCreate(true)}
            >
              <LayersPlusIcon /> {gt`Add space`}
            </Button>
          </PageEmptyState>
          {spaces.length > 0 && <SpaceList spaces={spaces} open={open} />}
          <RootModelsSection />
          <RootBudgetsSection />
        </div>
      )}
      <CreateSpaceDialog
        open={create}
        onOpenChange={setCreate}
        onCreated={(space) => open(space.id)}
      />
    </>
  );
}

export function SpacesSettings({ selectedId }: { selectedId: string | undefined }) {
  const gt = useGT();
  const { state, status, error, retryConnection, activeHostEnvironmentId } = useEcho();
  return (
    <SettingsPageContainer key={selectedId} className={selectedId ? "gap-6" : "min-h-full"}>
      {status !== "connected" && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          {error || gt`Connecting to the orchestration server…`}
          {error && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void retryConnection()}
            >{gt`Retry`}</Button>
          )}
        </div>
      )}
      {state.hydrated && (
        <SpaceSettingsContent key={activeHostEnvironmentId} selectedId={selectedId} />
      )}
    </SettingsPageContainer>
  );
}
