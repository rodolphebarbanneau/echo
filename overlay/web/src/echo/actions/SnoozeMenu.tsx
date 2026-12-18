import type { Action, IsoDateTime } from "@echo/contracts";
import { CalendarIcon, ClockIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import { useRecoveryLanguage } from "./recoverySubjects";
import { useEcho } from "../EchoProvider";
import {
  Button,
  Kbd,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  pickT3SnoozePreset,
  requestCustomSnooze,
  resolveT3SnoozePresets,
  useClientSettings,
  usePrimaryEnvironmentId,
  type T3SnoozePreset,
} from "../t3";
import {
  actionChromeCopy,
  buildBeforeDueSnoozePreset,
  buildSnoozePresets,
  canSnoozeAction,
  formatSnoozedUntilLabel,
  type SnoozePreset,
} from "./ActionView.logic";

function readNowMs(): number {
  return Date.now();
}

interface SnoozeMenuProps {
  readonly action: Action;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly disabled: boolean;
  readonly dueAt?: IsoDateTime | null | undefined;
  readonly onSelectPreset: (preset: SnoozePreset) => void;
  readonly side?: "top" | "bottom" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly triggerRender?: ReactElement | undefined;
  readonly triggerLabel?: string | undefined;
  readonly showShortcut?: boolean | undefined;
  readonly stopTriggerPropagation?: boolean | undefined;
}

/**
 * Shared native T3 Menu for snoozing (or re-snoozing) an Action across the Action view (`ActionView`),
 * Overview (`OrbitActionStage`), `SidebarSections`, and `ActionsSurface`.
 * Uses T3 Code's configurable `snoozePresets`, Echo's "Before it is due" preset, and T3's
 * shared `CustomSnoozeDialog` ("Custom date & time…").
 */
export function SnoozeMenu(props: SnoozeMenuProps) {
  return canSnoozeAction(props.action) ? <SnoozeOptions {...props} /> : null;
}

function SnoozeOptions({
  open,
  onOpenChange,
  disabled,
  dueAt,
  action,
  onSelectPreset,
  side = "top",
  align = "end",
  triggerRender,
  triggerLabel,
  showShortcut = true,
  stopTriggerPropagation = false,
}: SnoozeMenuProps) {
  const { activeHostEnvironmentId } = useEcho();
  const locale = useRecoveryLanguage();
  const fr = locale === "fr";
  const label = triggerLabel ?? actionChromeCopy(locale).snooze;
  const primaryEnvId = usePrimaryEnvironmentId();
  const timestampFormat = useClientSettings((s) => s.timestampFormat);

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [openedAtMs, setOpenedAtMs] = useState<number>(readNowMs);

  const isControlled = open !== undefined;
  const effectiveOpen = isControlled ? open : uncontrolledOpen;

  const setOpen = (nextOpen: boolean) => {
    if (nextOpen) {
      setOpenedAtMs(readNowMs());
    }
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  const resolvedEnvId = action.environmentId ?? activeHostEnvironmentId ?? primaryEnvId ?? null;
  const openedDate = new Date(openedAtMs);

  const t3Presets: ReadonlyArray<T3SnoozePreset> =
    effectiveOpen && resolvedEnvId !== null
      ? resolveT3SnoozePresets(openedDate, timestampFormat, resolvedEnvId)
      : [];

  const fallbackPresets =
    effectiveOpen && t3Presets.length === 0
      ? buildSnoozePresets(openedDate, { dueAt, locale })
      : [];

  const beforeDuePreset =
    effectiveOpen && t3Presets.length > 0
      ? buildBeforeDueSnoozePreset(openedDate, dueAt, locale)
      : null;

  const handlePickT3Preset = (preset: T3SnoozePreset) => {
    setOpen(false);
    if (!resolvedEnvId) return;
    const picked = pickT3SnoozePreset(t3Presets, preset.id, timestampFormat, resolvedEnvId);
    if (!picked) return;
    const snoozedUntil = picked.snoozedUntil as IsoDateTime;
    onSelectPreset({
      id: picked.id,
      label: picked.label,
      timeLabel: picked.whenLabel,
      toastLabel: formatSnoozedUntilLabel(snoozedUntil, undefined, locale) || picked.whenLabel,
      snoozedUntil,
    });
  };

  const handlePickCustom = async () => {
    setOpen(false);
    const choice = await requestCustomSnooze();
    if (!choice) return;
    const snoozedUntil = choice.snoozedUntil as IsoDateTime;
    const formatted = formatSnoozedUntilLabel(snoozedUntil, undefined, locale);
    onSelectPreset({
      id: "custom",
      label: fr ? "Personnalisé" : "Custom",
      timeLabel: formatted,
      toastLabel: formatted || (fr ? "à l’heure choisie" : "at custom time"),
      snoozedUntil,
    });
  };

  return (
    <Menu open={effectiveOpen} onOpenChange={setOpen}>
      <MenuTrigger
        disabled={disabled}
        onClick={stopTriggerPropagation ? (event) => event.stopPropagation() : undefined}
        render={triggerRender ?? <Button variant="ghost-muted" size="xs" disabled={disabled} />}
      >
        <ClockIcon className="size-3.5 shrink-0" />
        {label && <span className="flex-1 text-left">{label}</span>}
        {showShortcut ? <Kbd variant="outline">E</Kbd> : null}
      </MenuTrigger>
      <MenuPopup
        side={side}
        align={align}
        sideOffset={8}
        className="w-64"
        onClick={stopTriggerPropagation ? (event) => event.stopPropagation() : undefined}
      >
        <MenuGroup>
          <MenuGroupLabel>{fr ? "Reporter jusqu’à" : "Snooze until"}</MenuGroupLabel>
          {t3Presets.length > 0
            ? t3Presets.map((preset) => (
                <MenuItem
                  key={preset.id}
                  disabled={disabled}
                  onClick={() => handlePickT3Preset(preset)}
                >
                  <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                  <MenuItemDetail className="shrink-0 tabular-nums">
                    {preset.whenLabel}
                  </MenuItemDetail>
                </MenuItem>
              ))
            : fallbackPresets.map((preset) => (
                <MenuItem
                  key={preset.id}
                  disabled={disabled}
                  onClick={() => {
                    setOpen(false);
                    onSelectPreset(preset);
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                  <MenuItemDetail className="shrink-0 tabular-nums">
                    {preset.timeLabel}
                  </MenuItemDetail>
                </MenuItem>
              ))}
          {beforeDuePreset ? (
            <MenuItem
              key={beforeDuePreset.id}
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSelectPreset(beforeDuePreset);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{beforeDuePreset.label}</span>
              <MenuItemDetail className="shrink-0 tabular-nums">
                {beforeDuePreset.timeLabel}
              </MenuItemDetail>
            </MenuItem>
          ) : null}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem disabled={disabled} onClick={() => void handlePickCustom()}>
          <CalendarIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {fr ? "Choisir la date et l’heure…" : "Custom date & time…"}
          </span>
        </MenuItem>
        <MenuSeparator />
        <p className="px-2.5 py-1.5 text-2xs leading-snug text-muted-foreground">
          {fr
            ? "L’action se réactive si le fil change."
            : "Wakes automatically if the thread changes"}
        </p>
      </MenuPopup>
    </Menu>
  );
}
