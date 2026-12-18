import {
  ECHO_SERVER_VERSION,
  InspectionDiagnostic,
  isTargetProblem,
  type InspectionDiagnostic as Diagnostic,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { Button } from "../t3";
import { useOptionalEcho } from "../EchoProvider";

const knownDiagnostic = Schema.is(InspectionDiagnostic);
type LaunchDetails = {
  blocker: string | null;
  diagnostic: Diagnostic | undefined;
  durationMs?: number | undefined;
};
const base = "https://github.com/rodolphebarbanneau/echo/issues";

// Build from an allowlist even when disconnected. Never copy a workspace,
// checkout, user prompt, raw exception, host identifier or GitHub account.
export function diagnosticText(
  fr: boolean,
  version: string,
  agent: string,
  launch?: LaunchDetails,
  connected?: boolean,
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
  return [
    "# Echo " + safeVersion + " · " + os,
    connected === undefined
      ? ""
      : connected
        ? fr
          ? "Espace de travail connecté"
          : "Workspace connected"
        : fr
          ? "Connexion à l’espace de travail non établie"
          : "Workspace connection unavailable",
    launch
      ? (fr ? "Vérification du projet avant lancement" : "Pre-launch project check") +
        " (" +
        code +
        ")"
      : fr
        ? "Diagnostic local"
        : "Local diagnostic",
    duration !== undefined && Number.isSafeInteger(duration) && duration >= 0
      ? (fr ? "Durée du contrôle" : "Check duration") + " · " + duration + " ms"
      : "",
    fr ? "## Étapes pour reproduire" : "## Steps to reproduce",
    launch
      ? fr
        ? "1. Demander un travail nécessitant un projet.\n2. Consulter la vérification du projet dans les décisions."
        : "1. Request work that requires a project.\n2. Open the project check in Actions."
      : "",
    fr ? "## Résultat attendu" : "## Expected result",
    fr ? "## Résultat observé" : "## Actual result",
    launch
      ? fr
        ? "Une demande bloquée avant envoi. Aucun agent n’a démarré pour cette demande."
        : "One request blocked before dispatch. No worker started for this request."
      : "",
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
  // Settings can show a workspace that is not open on this device.
  const echo = workspaceId && workspaceId !== active?.activeHostEnvironmentId ? null : active;
  const report = diagnosticText(
    fr,
    echo?.state.hello?.serverVersion ?? ECHO_SERVER_VERSION,
    navigator.userAgent,
    launch,
    echo ? echo.status === "connected" : undefined,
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
    <details className="min-w-0 text-sm">
      <summary className="w-fit cursor-pointer font-medium">
        {fr ? "Signaler un problème avec Echo" : "Report a problem with Echo"}
      </summary>
      <p className="mt-2 text-muted-foreground">
        {fr
          ? "Ce brouillon reste sur votre appareil. Ajoutez vos observations sans données privées. Vérifiez les tickets existants avant de publier sur GitHub."
          : "This draft stays on your device. Add your observations without private information. Check existing issues before posting on GitHub."}
      </p>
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
    </details>
  );
}
