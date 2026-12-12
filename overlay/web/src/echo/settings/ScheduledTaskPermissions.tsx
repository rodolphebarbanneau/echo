import type { RuntimeMode } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { LucideIcon } from "lucide-react";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../t3";

type Permission = {
  readonly mode: RuntimeMode;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly disabledReason?: string;
  readonly description: string;
};

export function ScheduledTaskPermissions({
  choices,
  selectedMode,
  supported,
  permitted,
  disabled,
  bound,
  onChange,
}: {
  readonly choices: readonly Permission[];
  readonly selectedMode: RuntimeMode | undefined;
  readonly supported: readonly RuntimeMode[] | undefined;
  readonly permitted: readonly RuntimeMode[];
  readonly disabled: boolean;
  readonly bound: boolean;
  readonly onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const mode = choices.find((choice) => choice.mode === selectedMode);
  return (
    <>
      <Select
        value={selectedMode ?? null}
        disabled={bound || disabled}
        onValueChange={(value) => {
          if (value && permitted.includes(value)) onChange(value);
        }}
      >
        <SelectTrigger size="sm" id="scheduled-task-runtime-mode">
          <SelectValue placeholder={gt`Choose permissions`}>{mode?.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {choices.map(({ mode: value, label, icon: Icon, disabledReason, description }) => (
            <SelectItem key={value} value={value} disabled={!permitted.includes(value)}>
              <div className="grid gap-0.5">
                <span className="inline-flex items-center gap-1.5">
                  <Icon className="size-3.5" />
                  {label}
                </span>
                <span className="text-xs text-muted-foreground">
                  {disabledReason ??
                    (supported?.length && !supported.includes(value)
                      ? gt`Unavailable for this provider.`
                      : description)}
                </span>
              </div>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <p className="text-xs text-muted-foreground">
        {bound
          ? gt`This thread controls permissions, model and checkout. Choose a new thread to set them here.`
          : selectedMode === "full-access"
            ? gt`Runs can change files and run commands without asking you.`
            : gt`Unattended runs can pause until you approve a request.`}
      </p>
    </>
  );
}
