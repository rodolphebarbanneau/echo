import { useRef, useState } from "react";
import type { Action } from "@echo/contracts";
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
} from "../t3";
import {
  hasUncheckedStoppedPrerequisite,
  itemPrerequisiteState,
  labelDecisionReports,
  reportItemKey,
  type DecisionReport,
} from "./reportItems";

/** Mount only while the whole selection is current. A failed refresh or
 * permission change must discard the confirmation, including the item names. */
export function ConfirmReportChange({
  action,
  history,
  restart,
  optionLabel,
  reports,
  checked,
  confirm,
}: {
  readonly action: Action;
  readonly history: boolean;
  readonly restart: boolean;
  readonly optionLabel: string;
  readonly reports: readonly DecisionReport[];
  readonly checked: ReadonlySet<string>;
  readonly confirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const { locale } = useActionDecisionLocale(action);
  const copy = reportChangeCopy(locale, history, restart, checked.size);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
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
            <ul className="space-y-2 border-t border-border pt-3 text-sm">
              {open &&
                labelDecisionReports(reports).flatMap(({ report, items, source }) =>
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
