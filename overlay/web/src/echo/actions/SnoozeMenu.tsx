import type { IsoDateTime } from "@echo/contracts";
import { ClockIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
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
} from "../t3";
import { buildSnoozePresets, type SnoozePreset } from "./ActionView.logic";

/**
 * Shared native T3 Menu for snoozing an Action across Dashboard (`ActionView`) and
 * Overview (`OrbitActionStage`). Standardizes the `E` keyboard hint and automatic wake note.
 */
export function SnoozeMenu({
  open,
  onOpenChange,
  disabled,
  dueAt,
  onSelectPreset,
  side = "top",
  align = "end",
  triggerRender,
  triggerLabel = "Snooze",
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly dueAt?: IsoDateTime | null | undefined;
  readonly onSelectPreset: (preset: SnoozePreset) => void;
  readonly side?: "top" | "bottom" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly triggerRender?: ReactElement | undefined;
  readonly triggerLabel?: string | undefined;
}) {
  const [openedAtMs, setOpenedAtMs] = useState<number>(() => Date.now());
  const presets = buildSnoozePresets(new Date(openedAtMs), { dueAt });

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setOpenedAtMs(Date.now());
    }
    onOpenChange(nextOpen);
  };

  return (
    <Menu open={open} onOpenChange={handleOpenChange}>
      <MenuTrigger
        disabled={disabled}
        render={triggerRender ?? <Button variant="ghost-muted" size="xs" disabled={disabled} />}
      >
        <ClockIcon className="size-3.5" />
        <span className="flex-1 text-left">{triggerLabel}</span>
        <Kbd variant="outline">E</Kbd>
      </MenuTrigger>
      <MenuPopup side={side} align={align} sideOffset={8} className="w-64">
        <MenuGroup>
          <MenuGroupLabel>Snooze until</MenuGroupLabel>
          {presets.map((preset) => (
            <MenuItem
              key={preset.id}
              disabled={disabled}
              onClick={() => {
                onOpenChange(false);
                onSelectPreset(preset);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{preset.label}</span>
              <MenuItemDetail className="shrink-0 tabular-nums">{preset.timeLabel}</MenuItemDetail>
            </MenuItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <p className="px-2.5 py-1.5 text-2xs leading-snug text-muted-foreground">
          Wakes automatically if the thread changes
        </p>
      </MenuPopup>
    </Menu>
  );
}
