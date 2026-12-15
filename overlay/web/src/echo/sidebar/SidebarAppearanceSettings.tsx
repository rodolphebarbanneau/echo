import { type ReactNode, useRef, useState } from "react";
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
  SettingResetButton,
  SettingsRow,
  SettingsSection,
  SidebarPointerSensor,
  Switch,
  ToggleGroup,
  ToggleGroupItem,
  getClientSettings,
  updateClientSettings,
  useClientSettings,
  useGT,
  useSearchableSetting,
} from "../t3";
import { SidebarCardEditor, type PreviewProps } from "./cardEditor";
import { SidebarRowPreview } from "./SidebarRowPreview";
import { SectionOrderEditor } from "./SectionOrderEditor";
import { useSidebarPreferences } from "./useSidebarPreferences";
import {
  ROW_DEFAULTS,
  migrateSidebarPreferences,
  resetSections,
  rowLayout,
  saveRow,
  saveSections,
  sidebarLayout,
  type SectionKind,
  type SidebarPreferences,
} from "./layout";

// A settings change may have landed from another tab while a menu is open.
// Replace only the setting under edit in the most recent snapshot.
function update(edit: (current: SidebarPreferences) => SidebarPreferences) {
  const current = migrateSidebarPreferences(getClientSettings().spaceSidebar);
  void updateClientSettings({ spaceSidebar: edit(current) });
}

function SectionsSetting({ stored }: { readonly stored: SidebarPreferences }) {
  const gt = useGT();
  const setting = useSearchableSetting()("sidebar-sections");
  const [scope, setScope] = useState<SectionKind>("root");
  const doneRef = useRef<HTMLButtonElement>(null);
  const sensor = useRef<SidebarPointerSensor | null>(null);
  const working = useClientSettings((s) => s.sidebarWorkingShelfEnabled);
  const folders = useClientSettings((s) => s.boringSidebarEnabled);
  const { activeDisclosure, sections, showAll } = sidebarLayout(stored, scope);
  const customized = Boolean(
    stored.root || stored.space || stored.rootThreads || stored.activeHeader,
  );
  const reset = () => update(resetSections);
  const description = gt`Choose which sections appear and in what order.`;
  return (
    <SettingsRow
      {...setting}
      devicePreference
      description={description}
      resetAction={
        customized ? (
          <SettingResetButton ariaLabel={gt`Reset Sections to default`} onClick={reset} />
        ) : null
      }
      control={
        <Dialog
          onOpenChange={(open) => {
            if (!open) sensor.current?.cancel();
          }}
        >
          <DialogTrigger
            aria-label={gt`Customize Sections`}
            render={<Button type="button" variant="outline" size="sm" className="w-full sm:w-40" />}
          >
            {gt`Customize`}
          </DialogTrigger>
          <DialogPopup className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{setting.title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ToggleGroup
                    aria-label={gt`Sidebar context`}
                    value={[scope]}
                    onValueChange={([next]) => {
                      if (next === "root" || next === "space") setScope(next);
                    }}
                  >
                    <ToggleGroupItem value="root">{gt`Root`}</ToggleGroupItem>
                    <ToggleGroupItem value="space">{gt`Inside a Space`}</ToggleGroupItem>
                  </ToggleGroup>
                  {scope === "root" && (
                    <Select
                      value={showAll ? "all" : "unassigned"}
                      onValueChange={(value) =>
                        update((current) => {
                          const next = { ...current };
                          if (value === "unassigned") next.rootThreads = ["unassigned"];
                          else delete next.rootThreads;
                          return next;
                        })
                      }
                    >
                      <SelectTrigger
                        aria-label={gt`Threads at Root`}
                        size="sm"
                        className="sm:w-auto"
                      >
                        <SelectValue>
                          {showAll ? gt`All threads` : gt`Unassigned threads`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end">
                        <SelectItem value="all">{gt`All threads`}</SelectItem>
                        <SelectItem value="unassigned">{gt`Unassigned threads`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  )}
                </div>
                <SectionOrderEditor
                  key={scope}
                  scope={scope}
                  onSensorChange={(instance) => {
                    sensor.current = instance;
                  }}
                  sections={sections}
                  working={working && !folders}
                  onChange={(next) => update((current) => saveSections(current, scope, next))}
                />
                {folders ? (
                  <span className="text-xs text-muted-foreground">{gt`Project folders in Labs replace the Working section.`}</span>
                ) : !working ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    {gt`Working is turned off in General for this device.`}
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        void updateClientSettings({ sidebarWorkingShelfEnabled: true });
                      }}
                    >{gt`Enable Working`}</Button>
                  </div>
                ) : null}
                <label className="flex items-center justify-between gap-2 text-sm">
                  {gt`Show the Active heading at Root and inside Spaces`}
                  <Switch
                    checked={activeDisclosure}
                    onCheckedChange={(checked) =>
                      update((current) => {
                        const next = { ...current };
                        if (checked) delete next.activeHeader;
                        else next.activeHeader = ["hidden"];
                        return next;
                      })
                    }
                  />
                </label>
              </div>
            </DialogPanel>
            <DialogFooter variant="bare">
              <Button
                type="button"
                variant="ghost"
                disabled={!customized}
                onClick={() => {
                  reset();
                  doneRef.current?.focus();
                }}
              >
                {gt`Reset`}
              </Button>
              <DialogClose render={<Button ref={doneRef} type="button" />}>{gt`Done`}</DialogClose>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      }
    />
  );
}

const previews = {
  orchestratorRow: (props: PreviewProps) => <SidebarRowPreview {...props} kind="orchestratorRow" />,
  spaceRow: (props: PreviewProps) => <SidebarRowPreview {...props} kind="spaceRow" />,
  actionRow: (props: PreviewProps) => <SidebarRowPreview {...props} kind="actionRow" />,
  goalRow: (props: PreviewProps) => <SidebarRowPreview {...props} kind="goalRow" />,
};

export function SidebarAppearanceSettings({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const stored = useSidebarPreferences();
  const rows = [
    {
      id: "orchestrator-rows",
      kind: "orchestratorRow",
      description: gt`Choose what the Orchestrator row shows at Root and inside Spaces.`,
    },
    {
      id: "space-rows",
      kind: "spaceRow",
      description: gt`Choose what each Space row shows, and where.`,
    },
    {
      id: "action-rows",
      kind: "actionRow",
      description: gt`Choose what each Action row shows, and where.`,
    },
    {
      id: "goal-rows",
      kind: "goalRow",
      description: gt`Choose what each Goal row shows, and where.`,
    },
  ] as const;
  return (
    <SettingsSection id="appearance-sidebar" title={gt`Sidebar`}>
      <SectionsSetting stored={stored} />
      {rows.map(({ id, kind, description }) => (
        <SidebarCardEditor
          key={id}
          value={{
            id,
            description,
            layout: rowLayout(stored, kind),
            defaults: ROW_DEFAULTS[kind],
            labels: {
              title: kind === "actionRow" ? gt`Title` : gt`Name`,
              icon: kind === "orchestratorRow" ? gt`Icon` : gt`Icon or image`,
              goals: gt`Active goals`,
              progress: gt`Progress`,
              pending: gt`Pending actions`,
              working: gt`Running threads`,
              activity: gt`Activity indicator`,
              projects: gt`Project and goal counts`,
              age: kind === "actionRow" ? gt`Age` : gt`Last activity`,
              checks: gt`Check count`,
              type: gt`Type`,
              status: kind === "spaceRow" ? gt`Orchestrator status` : gt`Status`,
              space: kind === "orchestratorRow" ? gt`Root or Space` : gt`Space or goal`,
              thread: gt`Source thread or goal`,
              due: gt`Due date`,
              urgency: gt`Urgency`,
            },
            save: (next) => update((current) => saveRow(current, kind, next)),
            preview: previews[kind],
          }}
        >
          {children}
        </SidebarCardEditor>
      ))}
      {children}
    </SettingsSection>
  );
}
