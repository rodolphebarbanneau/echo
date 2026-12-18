import type { RecoveryItemPreview, RecoveryPage } from "@echo/contracts";
import { Button, Checkbox } from "../t3";

type Report = RecoveryPage["reports"][number];
type Correction = NonNullable<RecoveryItemPreview["correction"]>;
type Props = {
  fr: boolean;
  selected: ReadonlySet<string>;
  select: (next: ReadonlySet<string>) => void;
  busy: boolean;
};

function category(item: RecoveryItemPreview, fr: boolean) {
  if (item.context === "possible_example") return fr ? "Exemple possible" : "Possible example";
  if (item.context === "observation") return "Observation";
  const kinds = fr
    ? { task: "Tâche", blocker: "Blocage", decision: "Décision", review: "Observation" }
    : { task: "Task", blocker: "Blocker", decision: "Decision", review: "Observation" };
  if (item.context === "inferred") return kinds[item.kind] + (fr ? " à confirmer" : " to verify");
  return kinds[item.kind] + (fr ? " · rapport de l’agent" : " · worker report");
}

function protection(reason: NonNullable<Correction["blockedBy"]>, fr: boolean) {
  const words = fr
    ? {
        ambiguous: "Plusieurs passages correspondent à cet extrait.",
        decision: "Une décision est déjà liée à cet élément.",
        operation: "Une opération en attente ou déjà tentée protège cet élément.",
        run: "Un agent est déjà chargé de ce suivi.",
        dependency: "Vérifiez les dépendances avant toute correction.",
      }
    : {
        ambiguous: "More than one passage matches this excerpt.",
        decision: "This item is linked to a decision.",
        operation: "A pending or attempted operation protects this item.",
        run: "This item already depends on a worker run.",
        dependency: "Review the dependencies before correcting this item.",
      };
  return words[reason];
}

function itemKey(report: Report, item: RecoveryItemPreview) {
  return JSON.stringify([report.key, report.correctionSource?.revision, item.itemId]);
}

export function selectedCorrections(
  page: RecoveryPage,
  selected: ReadonlySet<string>,
  fr: boolean,
) {
  return page.reports.flatMap((report) =>
    (report.previews ?? []).flatMap((item) => {
      const source = report.correctionSource;
      const correction = item.correction;
      if (!source || !correction || correction.blockedBy || !selected.has(itemKey(report, item)))
        return [];
      const userReason = fr
        ? "J’ai vérifié cet extrait. Il ne demande aucun travail."
        : "I checked this excerpt. It does not request any work.";
      return [
        {
          ...source,
          itemId: item.itemId,
          reason:
            correction.proposedReason && correction.proposedReason.trim().length >= 12
              ? correction.proposedReason
              : userReason,
        },
      ];
    }),
  );
}

function Excerpt({ text }: { text: string }) {
  // Keep the entire source visible when deciding, including Markdown punctuation.
  return (
    <blockquote className="whitespace-pre-wrap border-l-2 pl-2 text-foreground">{text}</blockquote>
  );
}

function BriefText({ text }: { text: string }) {
  if (text.length <= 160) return <span>{text}</span>;
  const preview = Array.from(text)
    .slice(0, 155)
    .join("")
    .replace(/\s+\S*$/u, "");
  return (
    <details>
      <summary className="cursor-pointer rounded-sm hover:text-foreground">{preview}…</summary>
      <span className="whitespace-pre-wrap">{text}</span>
    </details>
  );
}

export function RecoveryItem({
  report,
  item,
  text,
  fr,
  selected,
  select,
  busy,
}: Props & { report: Report; item: RecoveryItemPreview; text: string }) {
  const correction = item.correction;
  const key = itemKey(report, item);
  const checked = selected.has(key);
  const protectedItem = correction?.blockedBy;
  const source = correction?.excerpt;
  const proposed = correction?.proposedReason;
  const unavailable = fr ? "Indisponible" : "Unavailable";
  return (
    <div className="grid gap-1">
      <div className="text-xs">{category(item, fr)}</div>
      {source && (proposed || checked) ? <Excerpt text={source} /> : <BriefText text={text} />}
      {proposed && (
        <p>
          {fr ? "Motif proposé" : "Suggested reason"} · {proposed}
        </p>
      )}
      {correction && protectedItem && (
        <div className="space-y-0.5 text-xs">
          <p>
            {fr ? "Correction indisponible" : "Correction unavailable"} ·{" "}
            {protection(protectedItem, fr)}
          </p>
          {correction.prerequisites.length > 0 && (
            <p>
              {fr ? "Prérequis" : "Requires"} ·{" "}
              {correction.prerequisites.map((t) => t || unavailable).join(" · ")}
            </p>
          )}
          {correction.dependents.length > 0 && (
            <p>
              {fr ? "Éléments qui en dépendent" : "Needed by"} ·{" "}
              {correction.dependents.map((t) => t || unavailable).join(" · ")}
            </p>
          )}
        </div>
      )}
      {correction && !protectedItem && report.correctionSource && (
        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            aria-label={(fr ? "Erreur d’extraction" : "Extraction mistake") + " · " + text}
            checked={checked}
            disabled={busy || (!checked && selected.size >= 64)}
            onCheckedChange={(value) => {
              const next = new Set(selected);
              if (value) next.add(key);
              else next.delete(key);
              select(next);
            }}
          />
          {fr ? "Extrait pris à tort pour du travail" : "Mistaken for work"}
        </label>
      )}
    </div>
  );
}

export function CorrectionControls({
  fr,
  selected,
  select,
  busy,
  confirm,
}: Props & { confirm: () => void }) {
  const count = selected.size;
  if (!count) return null;
  const label = fr
    ? count === 1
      ? "Confirmer 1 correction"
      : `Confirmer ${count} corrections`
    : count === 1
      ? "Confirm 1 correction"
      : `Confirm ${count} corrections`;
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <p>
        {fr
          ? "Seuls les extraits cochés seront écartés. Le rapport d’origine et les autres suivis resteront inchangés. Aucune tâche ne sera lancée, arrêtée ou marquée comme terminée."
          : "Only checked excerpts will be dismissed. Original reports and other follow-ups stay unchanged. No work will be started, stopped or marked complete."}
      </p>
      {count === 64 && (
        <p>
          {fr
            ? "Confirmez ces 64 corrections avant de poursuivre."
            : "Confirm these 64 corrections to select more."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={confirm}>
          {label}
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => select(new Set())}>
          {fr ? "Annuler la sélection" : "Clear selection"}
        </Button>
      </div>
    </div>
  );
}
