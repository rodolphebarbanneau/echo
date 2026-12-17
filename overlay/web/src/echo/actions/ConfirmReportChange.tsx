import { useRef, useState } from "react";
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
import { labelDecisionReports, reportItemKey, type DecisionReport } from "./reportItems";

/** Mount only while the whole selection is current. A failed refresh or
 * permission change must discard the confirmation, including the item names. */
export function ConfirmReportChange({
  history,
  restart,
  optionLabel,
  reports,
  checked,
  confirm,
}: {
  readonly history: boolean;
  readonly restart: boolean;
  readonly optionLabel: string;
  readonly reports: readonly DecisionReport[];
  readonly checked: ReadonlySet<string>;
  readonly confirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const verb = restart ? "Restart" : history ? "Stop" : "Save and stop";
  const title = `${verb} ${checked.size} ${checked.size === 1 ? "item" : "items"}`;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {restart ? "Review restart" : "Review stops"} ({checked.size})
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup initialFocus={cancel}>
          <AlertDialogHeader className="overflow-y-auto text-left wrap-anywhere">
            <AlertDialogTitle>{title}?</AlertDialogTitle>
            <AlertDialogDescription>
              {history ? "Saved answer" : "Your answer"} · <strong>{optionLabel}</strong>
            </AlertDialogDescription>
            <p className="text-sm">
              {restart
                ? "Echo will return these items to the queue for review. Restarting does not repeat a previous operation. Check what already happened before authorizing any new work."
                : "These items cannot run until you restart them, even if your answer asks Echo to continue. Running workers and Goal checks stay unchanged."}
            </p>
            <ul className="space-y-2 border-t border-border pt-3 text-sm">
              {open &&
                labelDecisionReports(reports).flatMap(({ report, items, source }) =>
                  items.flatMap(({ item, text }) => {
                    const key = reportItemKey(report, item);
                    return checked.has(key)
                      ? [
                          <li key={key}>
                            <span className="font-medium">{text}</span>
                            <span className="block text-xs text-muted-foreground">{source}</span>
                            {restart &&
                              item.dependsOn?.some((id) =>
                                report.items.some(
                                  (dependency) =>
                                    dependency.id === id &&
                                    dependency.disposition?.kind === "stopped" &&
                                    !checked.has(reportItemKey(report, dependency)),
                                ),
                              ) && (
                                <span className="block text-xs text-warning-foreground">
                                  A prerequisite is still stopped. This item may stay blocked.
                                </span>
                              )}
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
                  Back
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
              {title}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
