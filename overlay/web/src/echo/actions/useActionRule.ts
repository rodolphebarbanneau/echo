import type { Action } from "@echo/contracts";
import { useRef, useState } from "react";
import { toastManager } from "../t3";

/** The full Action and Orbit share both the preflight and final save check. */
export function useActionRule(canSaveRule: boolean) {
  const [saveRule, setSaveRule] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [ruleError, setRuleError] = useState(false);
  const ruleInputRef = useRef<HTMLInputElement>(null);

  const focusRuleInput = () => {
    requestAnimationFrame(() => ruleInputRef.current?.focus());
  };
  const validateRuleSelection = (action: Action) => {
    if (!saveRule || !canSaveRule) return { ok: true, text: "" };
    const text = ruleText.trim() || action.recommendation?.suggestedRule?.trim() || "";
    setRuleError(!text);
    if (!text) {
      focusRuleInput();
      toastManager.add({
        title: "Add a rule before answering",
        description: 'Describe the rule to save, or uncheck "Do this yourself next time".',
        type: "warning",
      });
    }
    return { ok: !!text, text };
  };
  return {
    saveRule,
    ruleText,
    ruleError,
    ruleInputRef,
    focusRuleInput,
    validateRuleSelection,
    onSaveRuleChange(checked: boolean) {
      setSaveRule(checked);
      setRuleError(false);
    },
    onRuleTextChange(text: string) {
      setRuleText(text);
      if (text.trim()) setRuleError(false);
    },
    resetAfterResolve() {
      setSaveRule(false);
      setRuleText("");
      setRuleError(false);
    },
  };
}
