import type { DismissExtraction, WorkerResult } from "@echo/contracts";
import { useState } from "react";
import { Button, Textarea } from "../t3";

type Item = WorkerResult["items"][number];

export function ReportExtractionReview({
  locale,
  report,
  item,
  focusItem,
  dismiss,
  refresh,
}: {
  readonly locale: "en" | "fr";
  readonly report: WorkerResult;
  readonly item: Item;
  readonly focusItem: (id: string) => void;
  readonly dismiss: (input: DismissExtraction) => Promise<unknown>;
  readonly refresh: () => void;
}) {
  const fr = locale === "fr";
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const { extractionReview: review } = item;
  const { revision, assignmentRevision } = report;
  if (!review || revision === undefined || assignmentRevision === undefined) return null;

  const dependents = report.items.filter((other) => other.dependsOn?.includes(item.id));
  const blockedBy =
    review.blockedBy ?? (item.dependsOn?.length || dependents.length ? "dependency" : undefined);
  const warning =
    blockedBy &&
    {
      operation: fr
        ? "Une opération est déjà enregistrée. Vérifiez l’Action liée ou la conversation du worker."
        : "This item has a recorded operation. Review its Action or the worker conversation.",
      decision: fr
        ? "Cet élément est lié à une décision. Examinez l’Action séparément."
        : "This item is linked to a decision. Review its Action separately.",
      run: fr
        ? "Vérifiez d’abord l’exécution liée à cet élément."
        : "Review the linked worker run first.",
      dependency: fr
        ? "Examinez séparément les éléments liés. Leurs prérequis restent en place."
        : "Review the related items separately. Their prerequisites stay in place.",
      ambiguous: fr
        ? "Cet extrait apparaît plusieurs fois. Vérifiez les occurrences dans la réponse complète."
        : "This text appears more than once. Review each occurrence in the full reply.",
    }[blockedBy];
  if (!open)
    return (
      <button
        type="button"
        className="block cursor-pointer text-left text-primary hover:underline"
        onClick={() => setOpen(true)}
      >
        {blockedBy
          ? fr
            ? "Vérifier l’extraction"
            : "Review extraction"
          : fr
            ? "Écarter comme erreur d’extraction"
            : "Dismiss as extraction error"}
      </button>
    );

  const ready = reason.trim().length >= 12 && reason.length <= 500 && state === "idle";
  const submit = async () => {
    if (!ready || blockedBy) return;
    setState("saving");
    try {
      await dismiss({
        spaceId: report.spaceId,
        resultId: report.id,
        revision,
        assignmentRevision,
        itemId: item.id,
        reason: reason.trim(),
        confirmed: true,
      });
      refresh();
    } catch {
      setState("failed");
    }
  };
  const reasonLabel = fr ? "Motif (12 à 500 caractères)" : "Reason (12 to 500 characters)";
  return (
    <div className="mt-2 space-y-2 rounded-lg bg-muted p-3">
      <p className="font-medium">{fr ? "Extrait de la réponse" : "Source excerpt"}</p>
      <blockquote className="border-l-2 border-border pl-2 whitespace-pre-wrap">
        {review.excerpt}
      </blockquote>
      {warning ? (
        <p>{warning}</p>
      ) : (
        <>
          <p>
            {fr
              ? "Aucune dépendance ni décision liée. Seuls les rappels pour cet élément seront retirés. Le travail reste inchangé."
              : "No dependencies or linked decisions. This removes reminders for this item only. It leaves the work unchanged."}
          </p>
          <label className="block">
            {reasonLabel}
            <Textarea
              rows={2}
              maxLength={500}
              value={reason}
              disabled={state !== "idle"}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
        </>
      )}
      {dependents.map((other) => (
        <button
          type="button"
          key={other.id}
          className="block cursor-pointer text-left text-primary hover:underline"
          onClick={() => focusItem(other.id)}
        >
          {fr ? "Prérequis de" : "Required by"} · {other.text}
        </button>
      ))}
      {state === "failed" && (
        <p role="alert">
          {fr
            ? "Correction non confirmée. Actualisez le rapport avant de réessayer."
            : "Correction unconfirmed. Refresh the report before trying again."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {state === "failed" ? (
          <Button
            size="xs"
            onClick={() => {
              setState("idle");
              refresh();
            }}
          >
            {fr ? "Actualiser" : "Refresh"}
          </Button>
        ) : !blockedBy ? (
          <Button size="xs" disabled={!ready} onClick={() => void submit()}>
            {fr ? "Confirmer l’erreur d’extraction" : "Confirm extraction error"}
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={state === "saving"}
          onClick={() => {
            setState("idle");
            setOpen(false);
            setReason("");
          }}
        >
          {blockedBy ? (fr ? "Fermer" : "Close") : fr ? "Annuler" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}
