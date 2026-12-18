import type { EchoClientState } from "@echo/client/sync";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts";
import { useOptionalEcho } from "../EchoProvider";
import { useEnvironmentScope, SettingsSection } from "../t3";
import { DiagnosticReport } from "./DiagnosticReport";

// Session grants and the worker's machine grants are separate. A disconnected
// session never inherits a permission from the last successful snapshot.
export function currentWorkers(state: EchoClientState, read: boolean) {
  if (!read || state.status !== "connected" || !state.hydrated) return [];
  return [...state.environments.values()]
    .filter(
      (env) =>
        env.role === "worker" &&
        env.status !== "removed" &&
        !state.otherWorkspaceHosts?.has(env.environmentId),
    )
    .map(({ environmentId, name, status, scopes }) => ({
      environmentId,
      name,
      online: status === "connected",
      inspect: status === "connected" && scopes.includes(AuthOrchestrationReadScope),
      operate: status === "connected" && scopes.includes(AuthOrchestrationOperateScope),
      write: status === "connected" && scopes.includes(AuthSourceControlWriteScope),
    }));
}

export function WorkspaceDiagnostics({
  fr,
  selectedId,
}: {
  fr: boolean;
  selectedId?: string | undefined;
}) {
  const echo = useOptionalEcho();
  const host = echo?.activeHostEnvironmentId ?? null;
  const read = useEnvironmentScope(host, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(host, AuthOrchestrationOperateScope);
  const configure = useEnvironmentScope(host, AuthSettingsWriteScope);
  const t = (en: string, french: string) => (fr ? french : en);
  const ready = !!host && echo?.status === "connected" && echo.state.hydrated && read;
  const grants = [
    t("Read workspace", "Consulter l’espace de travail"),
    ...(operate ? [t("Answer Actions", "Répondre aux décisions")] : []),
    ...(configure ? [t("Change settings", "Modifier les réglages")] : []),
  ];
  const workers = ready ? currentWorkers(echo.state, read) : [];
  return (
    <SettingsSection id="diagnostics" title={t("Diagnostics", "Diagnostic")}>
      <div className="space-y-3 px-4 py-3 text-sm">
        <details>
          <summary className="w-fit cursor-pointer font-medium">
            {t("Connection and permissions", "Connexion et autorisations")}
          </summary>
          {selectedId && host !== selectedId ? (
            <p className="mt-2 text-muted-foreground">
              {t(
                "Open this workspace to check its permissions.",
                "Ouvrez cet espace de travail pour vérifier vos autorisations.",
              )}
            </p>
          ) : !ready ? (
            <p className="mt-2 text-muted-foreground">
              {t(
                "Permissions unavailable. Check your connection and workspace access.",
                "Autorisations indisponibles. Vérifiez la connexion et votre accès à cet espace de travail.",
              )}
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              <p>
                {t("Current workspace", "Espace de travail actif")} · {t("Connected", "Connecté")} ·{" "}
                {echo.state.automationPause
                  ? t("Automation paused", "Automatisation en pause")
                  : t("Automation enabled", "Automatisation activée")}
              </p>
              <dl className="space-y-2">
                <div>
                  <dt className="font-medium">{t("This device", "Cet appareil")}</dt>
                  <dd className="text-muted-foreground">{grants.join(" · ")}</dd>
                </div>
                {workers.map(({ environmentId, name, online, inspect, operate, write }) => (
                  <div key={environmentId}>
                    <dt className="wrap-anywhere font-medium">
                      <bdi>{name}</bdi>
                    </dt>
                    <dd className="text-muted-foreground">
                      {!online
                        ? t("Disconnected", "Déconnecté")
                        : [
                            inspect
                              ? t("Inspection allowed", "Inspection autorisée")
                              : t("No inspection access", "Inspection non autorisée"),
                            operate
                              ? t("Worker control allowed", "Contrôle autorisé")
                              : t("No worker control", "Contrôle non autorisé"),
                            write
                              ? t("Local Git writes allowed", "Écriture Git locale autorisée")
                              : t("No local Git writes", "Écriture Git locale non autorisée"),
                          ].join(" · ")}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Space rules and project access can still restrict a request. Check GitHub separately for permission to publish.",
                  "Les règles de l’espace et l’accès au projet peuvent limiter une demande. Vérifiez séparément le droit de publier sur GitHub.",
                )}
              </p>
            </div>
          )}
        </details>
        <DiagnosticReport fr={fr} workspaceId={selectedId} />
      </div>
    </SettingsSection>
  );
}
