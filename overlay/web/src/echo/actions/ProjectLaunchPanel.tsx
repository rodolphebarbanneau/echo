import type { Action } from "@echo/contracts";
import { useId, useState } from "react";
import { Button } from "../t3";

/** Radio selection is local only. Only Continue submits a target for the
 * ordinary launch policy check. The Action never contains executable options. */
export function ProjectLaunchPanel({
  action,
  disabled,
  held,
  fr,
  onChoose,
}: {
  readonly action: Action;
  readonly disabled: boolean;
  readonly held: boolean;
  readonly fr: boolean;
  readonly onChoose: (optionId: string) => void;
}) {
  const name = useId();
  const [selected, select] = useState<string | null>(null);
  const projects = action.options.filter((option) => option.id !== "cancel");
  const valid = projects.some((project) => project.id === selected);
  return (
    <fieldset className="min-w-0 space-y-3" disabled={disabled}>
      <legend className="text-sm font-semibold">
        {fr ? "Choisir un projet" : "Choose a Project"}
      </legend>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {fr
          ? "Continuer soumet la demande aux règles de l’espace. Le travail peut commencer immédiatement. Toute autorisation requise sera demandée séparément."
          : "Continue checks the Space policy. Work may start immediately. Echo asks separately for any required approval."}
      </p>
      <div className="grid max-h-[45dvh] min-w-0 gap-2 overflow-y-auto p-0.5">
        {projects.map(({ id, label, hint }) => (
          <label
            key={id}
            className="flex min-w-0 cursor-pointer items-start gap-3 rounded-xl border border-border bg-card p-3 hover:bg-accent has-checked:border-primary has-focus-visible:ring-2 has-focus-visible:ring-ring"
          >
            <input
              type="radio"
              name={name}
              disabled={held}
              value={id}
              className="mt-1 shrink-0 accent-primary"
              checked={selected === id}
              onChange={() => select(id)}
            />
            <span className="min-w-0 space-y-1">
              <span className="block text-sm font-medium wrap-anywhere">
                <bdi>{label}</bdi>
              </span>
              <span className="block text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                <bdi>{hint}</bdi>
              </span>
            </span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={disabled || held || !valid}
          onClick={() => {
            if (selected && valid) onChoose(selected);
          }}
        >
          {fr ? "Continuer" : "Continue"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onChoose("cancel")}
        >
          {fr ? "Annuler le lancement" : "Cancel launch"}
        </Button>
      </div>
    </fieldset>
  );
}
