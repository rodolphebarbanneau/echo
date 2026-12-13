import { useSidebarOutlineReset } from "./useSidebarOutline";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
  Switch,
  updateClientSettings,
  useGT,
  useSearchableSetting,
} from "../t3";
import { ActionFields, GoalFields, SpaceFields } from "./SidebarFields";
import { resetSidebarDisclosures, useHasSidebarDisclosures } from "./sidebarDisclosure";
import { useSidebarPreferences } from "./useSidebarPreferences";
import {
  canSwap,
  editLayout,
  OPTIONS,
  resolveFields,
  sidebarLayout,
  sidebarPreset,
  type Field,
  type LayoutKey,
  type SidebarPreferences,
} from "./layout";

const save = (spaceSidebar: SidebarPreferences) => {
  void updateClientSettings({ spaceSidebar });
};

function useLabels(): Record<Field, string> {
  const gt = useGT();
  return {
    actions: gt`Pending actions`,
    spaces: gt`Spaces`,
    goals: gt`Goals`,
    pinned: gt`Pinned`,
    active: gt`Active`,
    working: gt`Working`,
    snoozed: gt`Snoozed`,
    settled: gt`Settled`,
    icon: gt`Icon or image`,
    name: gt`Name`,
    progress: gt`Progress`,
    pending: gt`Pending actions`,
    activity: gt`Activity indicator`,
    projects: gt`Project and goal counts`,
    due: gt`Due date`,
    age: gt`Last activity`,
    checks: gt`Check count`,
    type: gt`Type`,
    status: gt`Status`,
    space: gt`Space or goal`,
    thread: gt`Source thread or goal`,
    urgency: gt`Urgency`,
  };
}

function RowPreview({
  kind,
  order,
}: {
  readonly kind: LayoutKey;
  readonly order: readonly Field[];
}) {
  const gt = useGT();
  if (kind === "root" || kind === "space") return null;
  const space = { name: gt`Website`, color: "#8465e0", icon: null, pinned: false };
  const progress = { pending: 1, total: 5, met: 3 };
  return (
    <div
      className={cn(
        "mx-auto mb-3 w-full max-w-[17rem] rounded-lg px-2.5 py-1.5",
        kind === "goalRow" && "bg-sidebar",
        kind === "actionRow" && "border border-sidebar-border bg-sidebar-control-surface",
        kind === "spaceRow" && "rounded-md bg-transparent px-(--sidebar-row-content-inset)",
      )}
      aria-label={gt`Preview`}
    >
      {kind === "goalRow" ? (
        <GoalFields
          order={order}
          progress={progress}
          goal={{
            title: gt`Ship the redesign`,
            status: "active",
            closeMode: "manual",
            loopEnabled: true,
          }}
        />
      ) : kind === "actionRow" ? (
        <ActionFields
          order={order}
          action={{ kind: "approval", ask: gt`Review the release`, rank: 1 }}
          space={space}
          thread={gt`Release notes`}
          age={gt`2m`}
        />
      ) : (
        <SpaceFields
          order={order}
          summary={{
            ...progress,
            space,
            goals: 1,
            leadGoal: gt`Ship the redesign`,
            activity: { working: 2, ask: 1, idle: 1, failed: 0, waiting: 0, landed: 1 },
            working: 2,
            projects: ["website"],
            latest: "2026-01-05T00:00:00Z",
          }}
        />
      )}
    </div>
  );
}

function Editor({
  kind,
  stored,
}: {
  readonly kind: LayoutKey;
  readonly stored: SidebarPreferences;
}) {
  const gt = useGT();
  const labels = useLabels();
  const visible = resolveFields(kind, stored);
  const hidden = OPTIONS[kind].filter((id) => !visible.includes(id));
  const move = (from: number, to: number) => {
    const next = [...visible];
    const moved = next.splice(from, 1)[0];
    if (!moved) return;
    next.splice(to, 0, moved);
    save(editLayout(stored, { [kind]: next }));
  };
  return (
    <>
      <RowPreview kind={kind} order={visible} />
      <ul className="divide-y divide-border">
        {[...visible, ...hidden].map((id, index) => {
          const enabled = index < visible.length;
          const name =
            kind === "actionRow" && id === "name"
              ? gt`Title`
              : kind === "actionRow" && id === "age"
                ? gt`Age`
                : kind === "spaceRow" && id === "working"
                  ? gt`Running thread count`
                  : kind === "spaceRow" && id === "goals"
                    ? gt`Active goals`
                    : labels[id];
          return (
            <li className="flex min-h-10 items-center gap-1 py-1" key={id}>
              <span className="min-w-0 flex-1 text-sm">{name}</span>
              {enabled && (
                <>
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={!canSwap(kind, id, visible[index - 1])}
                    aria-label={gt`Move ${{ name }} up`}
                    onClick={() => move(index, index - 1)}
                  >
                    <ArrowUpIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={!canSwap(kind, id, visible[index + 1])}
                    aria-label={gt`Move ${{ name }} down`}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDownIcon className="size-3.5" />
                  </Button>
                </>
              )}
              <Switch
                checked={enabled}
                disabled={id === "name"}
                aria-label={name}
                onCheckedChange={(checked) =>
                  save(
                    editLayout(stored, {
                      [kind]: checked ? [...visible, id] : visible.filter((field) => field !== id),
                    }),
                  )
                }
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}

const EDITORS = {
  "sidebar-sections": "root",
  "space-rows": "spaceRow",
  "goal-rows": "goalRow",
  "action-rows": "actionRow",
} as const;

function LayoutControl({
  id,
  stored,
}: {
  readonly id: keyof typeof EDITORS;
  readonly stored: SidebarPreferences;
}) {
  const gt = useGT();
  const setting = useSearchableSetting()(id);
  const [open, setOpen] = useState(false);
  const [root, setRoot] = useState(true);
  const sections = id === "sidebar-sections";
  const kind = sections && !root ? "space" : EDITORS[id];
  const description = sections
    ? gt`Choose which sections appear outside and inside a Space. Native drag targets keep Pinned above Active and Settled last.`
    : gt`Show, hide and reorder the details on each row.`;
  const customized =
    sidebarPreset(stored) === "custom" &&
    (stored[EDITORS[id]] !== undefined || (sections && (stored.space || stored.rootThreads)));
  const reset = () => {
    const next = { ...stored };
    delete next[EDITORS[id]];
    if (sections) {
      delete next.space;
      delete next.rootThreads;
      resetSidebarDisclosures();
    }
    save(next);
  };
  return (
    <SettingsRow
      {...setting}
      devicePreference
      description={description}
      resetAction={
        customized ? (
          <SettingResetButton ariaLabel={gt`Reset ${{ name: setting.title }}`} onClick={reset} />
        ) : null
      }
      control={
        <Dialog open={open} onOpenChange={setOpen}>
          <Button
            size="sm"
            variant="outline"
            aria-haspopup="dialog"
            className="w-full sm:w-40"
            aria-label={gt`Customize ${{ name: setting.title }}`}
            onClick={() => setOpen(true)}
          >
            {gt`Customize…`}
          </Button>
          <DialogPopup className="max-w-md">
            <DialogHeader>
              <DialogTitle>{setting.title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {sections && (
                <>
                  <Select
                    value={root ? "root" : "space"}
                    onValueChange={(value) => setRoot(value === "root")}
                  >
                    <SelectTrigger aria-label={gt`Context`} className="mb-2 w-full" size="sm">
                      <SelectValue>{root ? gt`Outside a Space` : gt`Inside a Space`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="root">{gt`Outside a Space`}</SelectItem>
                      <SelectItem value="space">{gt`Inside a Space`}</SelectItem>
                    </SelectPopup>
                  </Select>
                  {root && (
                    <label className="mb-3 flex items-center justify-between gap-2 text-sm">
                      {gt`Outside Spaces only`}
                      <Switch
                        checked={!sidebarLayout(stored, "root").showAll}
                        onCheckedChange={(checked) =>
                          save(
                            editLayout(stored, { rootThreads: [checked ? "unassigned" : "all"] }),
                          )
                        }
                      />
                    </label>
                  )}
                </>
              )}
              <Editor kind={kind} stored={stored} />
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button size="sm" />}>{gt`Done`}</DialogClose>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      }
    />
  );
}

export function SidebarAppearanceSettings({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const stored = useSidebarPreferences();
  const preset = sidebarPreset(stored);
  const hasDisclosures = useHasSidebarDisclosures();
  const { hasOutlines, resetSidebarOutlines } = useSidebarOutlineReset();
  const labels = { echo: "Echo", classic: gt`Classic`, custom: gt`Custom` };
  return (
    <SettingsSection id="appearance-sidebar" title={gt`Sidebar`}>
      <SettingsRow
        {...setting("sidebar-preset")}
        devicePreference
        description={gt`Echo puts pending actions first. Classic keeps the native thread list. Switch back to Custom to restore your saved arrangement.`}
        resetAction={
          hasOutlines || hasDisclosures || Object.keys(stored).length > 0 ? (
            <SettingResetButton
              ariaLabel={gt`Reset sidebar layout and saved customizations`}
              onClick={() => {
                resetSidebarOutlines();
                resetSidebarDisclosures();
                save({});
              }}
            />
          ) : null
        }
        control={
          <Select
            value={preset}
            onValueChange={(value) => {
              if (value === "classic" || value === "echo" || value === "custom") {
                save({ ...stored, preset: [value] });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-40"
              aria-label={gt`Sidebar layout preset`}
            >
              <SelectValue>{labels[preset]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              <SelectItem value="echo">{labels.echo}</SelectItem>
              <SelectItem value="classic">{labels.classic}</SelectItem>
              <SelectItem value="custom">{labels.custom}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <LayoutControl id="sidebar-sections" stored={stored} />
      {children}
      <LayoutControl id="space-rows" stored={stored} />
      <LayoutControl id="goal-rows" stored={stored} />
      <LayoutControl id="action-rows" stored={stored} />
    </SettingsSection>
  );
}
