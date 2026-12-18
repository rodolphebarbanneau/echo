import { useRef, useState } from "react";
import type { Action, ReportIntent } from "@echo/contracts";
import { reportChangeCopy } from "./actionLocale";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Checkbox,
} from "../t3";
import {
  hasUncheckedStoppedPrerequisite,
  itemPrerequisiteState,
  labelDecisionReports,
  reportItemKey,
  stoppedPrerequisites,
  type DecisionReport,
} from "./reportItems";

/** Mount only while the whole selection is current. A failed refresh or
 * permission change must discard the confirmation, including the item names. */
export function ConfirmReportChange({
  action,
  history,
  restart,
  optionLabel,
  reportIntent,
  reports,
  checked,
  confirm,
}: {
  readonly action: Action;
  readonly history: boolean;
  readonly restart: boolean;
  readonly optionLabel: string;
  readonly reportIntent?: ReportIntent | undefined;
  readonly reports: readonly DecisionReport[];
  readonly checked: ReadonlySet<string>;
  readonly confirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const separateConfirmation = !history && !restart && !reportIntent;
  const cancel = useRef<HTMLButtonElement>(null);
  const { locale } = useActionDecisionLocale(action);
  const copy = reportChangeCopy(locale, history, restart, checked.size);
  const fr = locale === "fr";
  const remaining = reports.reduce((sum, report) => sum + report.items.length, 0) - checked.size;
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setAcknowledged(false);
          setOpen(true);
        }}
      >
        {copy.review} ({checked.size})
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup initialFocus={cancel}>
          <AlertDialogHeader className="overflow-y-auto text-left wrap-anywhere">
            <AlertDialogTitle>
              {copy.title}
              {locale === "fr" ? " ?" : "?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {copy.answer} · <strong>{optionLabel}</strong>
            </AlertDialogDescription>
            <p className="text-sm">{copy.explanation}</p>
            {!history && (
              <p className="text-sm font-medium">
                {fr
                  ? `Suivis arrêtés après confirmation · ${checked.size}. Suivis laissés en attente · ${remaining}.`
                  : `Stops after confirmation · ${checked.size}. Follow-ups left pending · ${remaining}.`}
                {remaining > 0 &&
                  (fr
                    ? " Des rappels restent possibles pour les autres éléments."
                    : " Other items may still trigger reminders.")}
              </p>
            )}
            <ul className="space-y-2 border-t border-border pt-3 text-sm">
              {open &&
                labelDecisionReports(reports, locale).flatMap(({ report, items, source }) =>
                  items.flatMap(({ item, text }) => {
                    const key = reportItemKey(report, item);
                    const prerequisites = itemPrerequisiteState(report, item);
                    return checked.has(key)
                      ? [
                          <li key={key}>
                            <span className="font-medium">{text}</span>
                            <span className="block text-xs text-muted-foreground">{source}</span>
                            {restart &&
                              (hasUncheckedStoppedPrerequisite(report, item, checked) ? (
                                <span className="block text-xs text-warning-foreground">
                                  {copy.stopped}
                                  {stoppedPrerequisites(report, item, checked).map((dependency) => (
                                    <strong key={dependency.itemId}> · {dependency.text}</strong>
                                  ))}
                                </span>
                              ) : prerequisites.status === "waiting" || prerequisites.hasWaiting ? (
                                <span className="block text-xs text-muted-foreground">
                                  {copy.waiting}
                                </span>
                              ) : prerequisites.status === "review" || prerequisites.hasReview ? (
                                <span className="block text-xs text-muted-foreground">
                                  {copy.reviewNeeded}
                                </span>
                              ) : null)}
                          </li>,
                        ]
                      : [];
                  }),
                )}
            </ul>
            {separateConfirmation && (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={acknowledged}
                  onCheckedChange={setAcknowledged}
                />
                {fr
                  ? "Je confirme l’arrêt de ces éléments, même si ma réponse demande de continuer."
                  : "I want to stop these items even if my answer asks to continue."}
              </label>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={
                <Button ref={cancel} variant="outline">
                  {copy.back}
                </Button>
              }
            />
            <Button
              variant={restart ? "default" : "destructive"}
              disabled={separateConfirmation && !acknowledged}
              onClick={() => {
                setOpen(false);
                confirm();
              }}
            >
              {copy.title}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
