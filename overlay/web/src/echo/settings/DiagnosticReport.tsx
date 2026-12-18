import {
  ECHO_RPC_METHODS,
  ECHO_SERVER_VERSION,
  InspectionDiagnostic,
  isTargetProblem,
  RecentInspectionFailure,
  sanitizePublicIssueText,
  type InspectionDiagnostic as Diagnostic,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";
import { Button } from "../t3";
import { useOptionalEcho } from "../EchoProvider";

const knownDiagnostic = Schema.is(InspectionDiagnostic);
const knownFailure = Schema.is(RecentInspectionFailure);
type LaunchDetails = {
  blocker: string | null;
  diagnostic: Diagnostic | undefined;
  durationMs?: number | undefined;
  checkedAt?: string | undefined;
  preflight?: boolean;
  operation?: RecentInspectionFailure["operation"];
};
const base = "https://github.com/rodolphebarbanneau/echo/issues";
const notesLimit = 2000;

function safeTime(raw: string | undefined) {
  if (!raw || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/u.test(raw))
    return;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

function observation(text: string | undefined) {
  if (!text) return "";
  const safe = sanitizePublicIssueText(text, { maxChars: notesLimit });
  if (!safe.ok) return "";
  return safe.text
    .replace(
      /\bhttps?:\/\/\S+|\b[\w.+-]+@[\w.-]+\.\w+|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/giu,
      "[…]",
    )
    .replace(
      /\b(?:prompt|project|projet|workspace|machine|account|compte|repository|dépôt|raw error|erreur brute)\s*[:=]\s*.+/giu,
      "[…]",
    );
}

// Build from an allowlist even when disconnected. Never copy a workspace,
// checkout, user prompt, raw exception, host identifier or GitHub account.
export function diagnosticText(
  fr: boolean,
  version: string,
  agent: string,
  launch?: LaunchDetails,
  connected?: boolean,
  notes?: { steps: string; expected: string; actual: string },
) {
  const os = /windows/i.test(agent)
    ? "Windows"
    : /android/i.test(agent)
      ? "Android"
      : /iphone|ipad/i.test(agent)
        ? "iOS"
        : /mac os/i.test(agent)
          ? "macOS"
          : /linux/i.test(agent)
            ? "Linux"
            : "?";
  const safeVersion = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version)
    ? version
    : ECHO_SERVER_VERSION;
  const code =
    launch && knownDiagnostic(launch.diagnostic)
      ? launch.diagnostic
      : launch?.blocker && isTargetProblem(launch.blocker)
        ? launch.blocker
        : "unknown";
  const duration = launch?.durationMs;
  const checkedAt = safeTime(launch?.checkedAt);
  const inspection = launch?.operation === "repositories" || launch?.operation === "tracked_folder";
  const operation =
    launch?.operation === "repositories"
      ? fr
        ? "Inspection du dépôt du projet"
        : "Project repository inspection"
      : launch?.operation === "tracked_folder"
        ? fr
          ? "Inspection d’un dossier suivi"
          : "Tracked folder inspection"
        : fr
          ? "Vérification du projet avant lancement"
          : "Pre-launch project check";
  const unknown = fr ? "Inconnu" : "Unknown";
  return [
    "# Echo " + safeVersion + " · " + os,
    connected === undefined
      ? fr
        ? "État de la connexion inconnu"
        : "Workspace connection unknown"
      : connected
        ? fr
          ? "Espace de travail connecté"
          : "Workspace connected"
        : fr
          ? "Connexion à l’espace de travail non établie"
          : "Workspace connection unavailable",
    launch ? operation + " (" + code + ")" : fr ? "Diagnostic local" : "Local diagnostic",
    launch
      ? (fr
          ? "Dernier échec observé dans cet espace de travail"
          : "Last failure observed in this workspace") +
        " · " +
        (checkedAt ?? unknown)
      : "",
    launch && duration !== undefined && Number.isSafeInteger(duration) && duration >= 0
      ? (fr ? "Durée du contrôle" : "Check duration") + " · " + duration + " ms"
      : launch
        ? fr
          ? "Durée inconnue"
          : "Duration unknown"
        : "",
    fr ? "## Étapes pour reproduire" : "## Steps to reproduce",
    observation(notes?.steps) ||
      (inspection
        ? fr
          ? "Demander à Echo d’inspecter les dépôts du projet."
          : "Ask Echo to inspect the project’s repositories."
        : launch
          ? fr
            ? "1. Demander un travail nécessitant un projet.\n2. Consulter la vérification du projet dans les décisions."
            : "1. Request work that requires a project.\n2. Open the project check in Actions."
          : unknown),
    fr ? "## Résultat attendu" : "## Expected result",
    observation(notes?.expected) ||
      (launch
        ? fr
          ? "Vérifier le projet et indiquer son état."
          : "Check the project and report its status."
        : unknown),
    fr ? "## Résultat observé" : "## Actual result",
    inspection
      ? fr
        ? "L’inspection n’a pas pu être confirmée."
        : "The inspection could not be verified."
      : launch?.preflight
        ? fr
          ? "Une demande bloquée avant envoi. Aucun agent n’a démarré pour cette demande."
          : "One request blocked before dispatch. No worker started for this request."
        : launch
          ? fr
            ? "Vérification impossible. Envoi non confirmé."
            : "Check unavailable. Dispatch unconfirmed."
          : "",
    observation(notes?.actual) || (launch ? "" : unknown),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function DiagnosticReport({
  fr,
  launch,
  workspaceId,
}: {
  fr: boolean;
  launch?: LaunchDetails;
  workspaceId?: string | undefined;
}) {
  const active = useOptionalEcho();
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="min-w-0 text-sm"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="w-fit cursor-pointer font-medium">
        {fr ? "Signaler un problème avec Echo" : "Report a problem with Echo"}
      </summary>
      <LocalReport
        key={JSON.stringify([active?.activeHostEnvironmentId, workspaceId])}
        fr={fr}
        launch={launch}
        expanded={expanded}
        workspaceId={workspaceId}
      />
    </details>
  );
}

function LocalReport({
  fr,
  launch,
  workspaceId,
  expanded,
}: {
  fr: boolean;
  launch: LaunchDetails | undefined;
  workspaceId: string | undefined;
  expanded: boolean;
}) {
  const active = useOptionalEcho();
  // Settings can show a workspace that is not open on this device.
  const echo =
    !active?.activeHostEnvironmentId ||
    (workspaceId && workspaceId !== active.activeHostEnvironmentId)
      ? null
      : active;
  const connected = echo ? echo.status === "connected" : undefined;
  const rpc = echo?.rpc;
  const [included, setIncluded] = useState<string>();
  const [recent, setRecent] = useState<RecentInspectionFailure | "failed" | null>();
  const [notes, setNotes] = useState({ steps: "", expected: "", actual: "" });
  const local = !launch;
  useEffect(() => {
    if (!expanded || !local || !rpc || !connected) return;
    let active = true;
    void rpc<RecentInspectionFailure | null>(ECHO_RPC_METHODS.recentInspectionFailure, {}).then(
      (value) => {
        if (!active) return;
        if (value === null) setRecent(null);
        else if (knownFailure(value)) setRecent(value);
        else setRecent("failed");
      },
      () => {
        if (active) setRecent("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [expanded, local, rpc, connected]);
  const failure = recent && recent !== "failed" ? recent : undefined;
  const signature =
    failure &&
    JSON.stringify([failure.operation, failure.checkedAt, failure.diagnostic, failure.durationMs]);
  const include = !!signature && included === signature;
  const selected =
    launch ??
    (include && failure
      ? {
          blocker: null,
          operation: failure.operation,
          diagnostic: failure.diagnostic,
          checkedAt: failure.checkedAt,
          durationMs: failure.durationMs,
          preflight: failure.operation === "launch",
        }
      : undefined);
  const report = diagnosticText(
    fr,
    echo?.state.hello?.serverVersion ?? ECHO_SERVER_VERSION,
    navigator.userAgent,
    selected,
    connected,
    notes,
  );
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  function download() {
    try {
      const file = new Blob([report + "\n"], { type: "text/markdown;charset=utf-8" });
      const link = document.createElement("a");
      link.download = "echo-diagnostic.md";
      link.href = URL.createObjectURL(file);
      try {
        link.click();
        setFailed(false);
      } finally {
        const url = link.href;
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch {
      setFailed(true);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(report);
      setCopied(report);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <div>
      <p className="mt-2 text-muted-foreground">
        {fr
          ? "Ce brouillon reste sur votre appareil. Ajoutez vos observations sans données privées. Vérifiez les tickets existants avant de publier sur GitHub."
          : "This draft stays on your device. Add your observations without private information. Check existing issues before posting on GitHub."}
      </p>
      {local &&
        (failure ? (
          <label className="mt-3 flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={include}
              onChange={(event) => setIncluded(event.target.checked ? signature : undefined)}
            />
            {fr
              ? "Inclure le dernier échec de vérification de cet espace de travail"
              : "Include the last inspection failure from this workspace"}
          </label>
        ) : (
          <p role="status" className="mt-2 text-muted-foreground">
            {!echo
              ? fr
                ? "Aucune vérification accessible ici. Ouvrez l’espace sélectionné pour consulter ses échecs."
                : "Open the selected workspace to check for inspection failures."
              : !connected
                ? fr
                  ? "Reconnectez cet espace de travail pour consulter ses échecs de vérification."
                  : "Reconnect this workspace to check for inspection failures."
                : recent === "failed"
                  ? fr
                    ? "Historique indisponible. Vérifiez vos droits de lecture et la version de l’hôte, puis rouvrez le rapport."
                    : "Inspection history unavailable. Check read access and the host version, then reopen this report."
                  : recent === undefined
                    ? fr
                      ? "Recherche d’un échec récent…"
                      : "Looking for a recent inspection failure…"
                    : fr
                      ? "Aucun échec enregistré depuis le démarrage de l’hôte dans les dernières 24 h. Demandez une vérification du dépôt et rouvrez le rapport."
                      : "No inspection failure recorded in the last 24 hours since the host started. Ask Echo to inspect the repository and reopen this report."}
          </p>
        ))}
      <details className="mt-3">
        <summary className="w-fit cursor-pointer font-medium">
          {fr ? "Ajouter des observations" : "Add observations"}
        </summary>
        {(["steps", "expected", "actual"] as const).map((field) => (
          <label key={field} className="mt-2 block">
            {field === "steps"
              ? fr
                ? "Vos étapes"
                : "Your steps"
              : field === "expected"
                ? fr
                  ? "Ce que vous attendiez"
                  : "What you expected"
                : fr
                  ? "Ce que vous avez constaté"
                  : "What happened"}
            <textarea
              className="mt-1 block w-full rounded-md border bg-background p-2 text-sm"
              rows={2}
              maxLength={notesLimit}
              value={notes[field]}
              onChange={(event) => setNotes({ ...notes, [field]: event.target.value })}
            />
          </label>
        ))}
        <p className="mt-2 text-xs text-muted-foreground">
          {fr
            ? "Vérifiez l’aperçu. Certains chemins et identifiants sont masqués automatiquement. Retirez les noms, demandes et messages d’erreur privés."
            : "Review the preview. Some paths and credentials are masked automatically. Remove private names, prompts and error messages."}
        </p>
      </details>
      <pre className="my-3 select-text rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
        {report}
      </pre>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
          {copied === report && !failed
            ? fr
              ? "Copié"
              : "Copied"
            : fr
              ? "Copier le diagnostic"
              : "Copy diagnostic"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={download}>
          {fr ? "Télécharger le rapport Markdown" : "Download Markdown report"}
        </Button>
        <a
          href={base + "?q=is%3Aissue"}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          {fr ? "Rechercher un ticket" : "Search issues"}
        </a>
        <a href={base + "/new"} target="_blank" rel="noopener noreferrer" className="underline">
          {fr ? "Ouvrir le formulaire GitHub" : "Open GitHub form"}
        </a>
      </div>
      {failed && (
        <p role="status">
          {fr
            ? "Sélectionnez le texte ci-dessus et copiez-le manuellement."
            : "Select the text above and copy it manually."}
        </p>
      )}
    </div>
  );
}
