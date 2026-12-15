import type { Action } from "@echo/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { canBeginAction, optionOnHold, type ActionAutomation } from "./ActionView.logic";

/** Direct choices give visual feedback before sending. A shortcut and a click
 * must obey the same guards, including when Ask first opens during that delay. */
export function useActionOptionPick({
  action,
  asking,
  disabled,
  automation,
  delay,
  onChoose,
}: {
  readonly action: Action | null;
  readonly asking: boolean;
  readonly disabled: boolean;
  readonly automation: ActionAutomation;
  readonly delay: number;
  readonly onChoose: (action: Action, optionId: string) => void;
}) {
  const [pick, setPick] = useState<{ action: Action; id: string } | null>(null);
  const blocked = (option: Action["options"][number]) =>
    asking || disabled || action?.status !== "open" || optionOnHold(action, option, automation);

  const commit = useEffectEvent((target: Action, id: string) => {
    setPick(null);
    const option = action?.options.find((item) => item.id === id);
    if (!option || blocked(option) || !canBeginAction(action, target, false)) return;
    onChoose(target, id);
  });
  useEffect(() => {
    if (!pick) return;
    const timer = setTimeout(() => commit(pick.action, pick.id), delay);
    return () => clearTimeout(timer);
  }, [pick, delay]);

  return {
    pickingOptionId: pick?.id ?? null,
    cancelPick: () => setPick(null),
    optionDisabled: (option: Action["options"][number]) =>
      blocked(option) || (pick !== null && pick.id !== option.id),
    pickOptionWithBeat: (id: string) => {
      const option = action?.options.find((item) => item.id === id);
      if (!action || !option || pick || blocked(option)) return;
      setPick({ action, id });
    },
  };
}
