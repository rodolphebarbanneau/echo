import {
  ECHO_RPC_METHODS,
  launchCheckOperation,
  type Action,
  LaunchCheck,
  type LaunchRequestHistory,
} from "@echo/contracts";
import { selectThreadAssignment } from "@echo/client/state/spaces";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import { Button } from "../t3";
import { DiagnosticReport } from "../settings/DiagnosticReport";
import { threadRouteState } from "../sidebar/threadRouteState";
import { useRecoveryAccess } from "./recoverySubjects";

const isLaunchCheck = Schema.is(LaunchCheck);

function purposeLabel(purpose: LaunchCheck["purpose"], fr: boolean) {
  if (purpose === "work") return fr ? "Travail" : "Work";
  if (purpose === "review") return fr ? "Revue" : "Review";
  if (purpose === "helper") return "Assistance";
  return fr ? "Type inconnu" : "Unknown purpose";
}

function SourceLink({
  action,
  source,
  fr,
}: {
  action: Action;
  source: NonNullable<LaunchRequestHistory["source"]>;
  fr: boolean;
}) {
  const navigate = useNavigate();
  const { environmentId, threadId } = source;
  return (
    <Button
      size="sm"
      variant="outline"
      type="button"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId },
          state: threadRouteState(action.spaceId),
        })
      }
    >
      {fr ? "Ouvrir la conversation d’origine" : "Open source thread"}
    </Button>
  );
}

function RequestHistory({
  action,
  detail,
  fr,
}: {
  action: Action;
  detail: LaunchCheck;
  fr: boolean;
}) {
  const { state } = useEcho();
  const rows = detail.history ?? [];
  if (!rows.length) return null;
  return (
    <details className="text-sm" open={rows.length > 1}>
      <summary className="cursor-pointer font-medium">
        {fr ? "Historique des demandes" : "Request history"} · {rows.length + (detail.omitted ?? 0)}
      </summary>
      <ol className="space-y-3 py-2">
        {rows.map(({ entryId, source, createdAt, finishedAt, purpose, delivery }, index) => {
          const owner =
            source && selectThreadAssignment(state, source.environmentId, source.threadId);
          const available =
            source &&
            owner &&
            owner.spaceId === action.spaceId &&
            owner.revision === source.assignmentRevision &&
            state.environments.get(source.environmentId)?.status !== "removed";
          const date = (at: string) => new Date(at).toLocaleString(fr ? "fr" : "en");
          return (
            <li key={entryId} className="space-y-1 border-l-2 border-border pl-3 wrap-anywhere">
              <div className="font-medium">
                {index + 1}. {purposeLabel(purpose ?? detail.purpose, fr)} · {date(createdAt)}
              </div>
              <p className="text-muted-foreground">
                {delivery === "refused"
                  ? fr
                    ? "Lancement refusé avant envoi"
                    : "Launch refused before dispatch"
                  : delivery === "accepted"
                    ? fr
                      ? "Commande acceptée, résultat à vérifier"
                      : "Command accepted, outcome needs verification"
                    : fr
                      ? "Envoi non confirmé"
                      : "Delivery unconfirmed"}
                {finishedAt && " · " + date(finishedAt)}
              </p>
              {available ? (
                <>
                  <p>
                    <bdi>{source.title}</bdi> · <bdi>{source.task}</bdi>
                  </p>
                  <SourceLink action={action} source={source} fr={fr} />
                </>
              ) : !detail.request ? (
                <p className="text-muted-foreground">
                  {fr
                    ? "Détails et lien d’origine indisponibles."
                    : "Original details and link unavailable."}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {!!detail.omitted && (
        <p>
          {fr ? "Autres demandes non affichées" : "Additional requests omitted"} · {detail.omitted}
        </p>
      )}
    </details>
  );
}

// This information stays out of notification previews, history and sync.
// Invalidate even if a different host publishes the same action ID.
export function LaunchRecovery({
  action,
  fr,
  canOperate,
  paused,
}: {
  action: Action;
  fr: boolean;
  canOperate: boolean;
  paused: boolean;
}) {
  const { rpc, mutate, state, status, activeHostEnvironmentId: host } = useEcho();
  const { members, hello, environments } = state;
  const access = useRecoveryAccess(state, true);
  const key = JSON.stringify([host, action.id, action.dedupeKey, action.status]);
  const [refresh, setRefresh] = useState(0);
  const [detail, setDetail] = useState<{
    key: string;
    value: LaunchCheck | null;
    access: number;
    refresh: number;
    members: typeof members;
    environments: typeof environments;
    hello: typeof hello;
    rpc: typeof rpc;
  }>();
  const [attempt, setAttempt] = useState<{
    key: string;
    rpc: typeof rpc;
    hello: typeof hello;
    phase: "checking" | "failed" | "blocked" | "ready";
  }>();
  const readable = canOperate && status === "connected";
  const actionId = action.id;
  const phase =
    attempt && attempt.key === key && attempt.hello === hello && attempt.rpc === rpc
      ? attempt.phase
      : "idle";
  const current =
    readable &&
    detail &&
    detail.key === key &&
    detail.access === access &&
    detail.refresh === refresh &&
    detail.members === members &&
    detail.environments === environments &&
    detail.hello === hello &&
    detail.rpc === rpc
      ? detail.value
      : undefined;
  useEffect(() => {
    if (!readable) return;
    let active = true;
    function finish(value: LaunchCheck | null) {
      if (active)
        setDetail({
          key,
          value: isLaunchCheck(value) ? value : null,
          members,
          environments,
          hello,
          rpc,
          access,
          refresh,
        });
    }
    void rpc<LaunchCheck>(ECHO_RPC_METHODS.actionsLaunchCheck, { actionId }).then(finish, () =>
      finish(null),
    );
    return () => {
      active = false;
    };
  }, [rpc, actionId, readable, members, environments, hello, key, access, refresh]);
  const recheckable =
    action.status === "open" &&
    !!launchCheckOperation(action) &&
    !!current?.request &&
    !!current.checkedAt &&
    (current.recheck === "available" || current.recheck === undefined);
  // Disconnect invalidates every permission and navigation target. Only the
  // anonymous facts from this exact host and Action survive for local export.
  const observed =
    !readable && status !== "connected" && detail?.key === key ? detail.value : current;
  async function check() {
    if (!recheckable || paused || phase === "checking" || phase === "ready") return;
    const pending = { key, rpc, hello, phase: "checking" as const };
    setAttempt(pending);
    try {
      const updated = await mutate<{ ready: boolean }>(ECHO_RPC_METHODS.actionsRecheckLaunch, {
        actionId,
      });
      setAttempt((current) =>
        current === pending ? { ...pending, phase: updated.ready ? "ready" : "blocked" } : current,
      );
    } catch {
      setAttempt((current) => (current === pending ? { ...pending, phase: "failed" } : current));
      setRefresh((value) => value + 1);
    }
  }
  const lines = [
    [
      fr ? "Dernière vérification" : "Last checked",
      current?.checkedAt ? new Date(current.checkedAt).toLocaleString(fr ? "fr" : "en") : undefined,
    ],
    [
      fr ? "Type de demande" : "Request purpose",
      current?.purpose && purposeLabel(current.purpose, fr),
    ],
    [fr ? "Demande" : "Request", current?.request],
    [fr ? "Dépôt demandé" : "Requested repository", current?.repository],
    [fr ? "Machines liées" : "Linked machines", current?.machines.join(", ")],
    [fr ? "Projets à vérifier" : "Projects to check", current?.projects.join(", ")],
    [
      fr ? "Projets liés correspondant à la demande" : "Linked project candidates",
      current && current.candidateCount > current.projects.length
        ? String(current.candidateCount)
        : undefined,
    ],
  ];
  return (
    <section
      className="my-4 space-y-3"
      aria-label={fr ? "Vérification du projet" : "Project check"}
    >
      {current && (
        <dl className="space-y-1 border-l-2 border-border pl-3 text-sm">
          {lines.map(
            ([label, value]) =>
              value && (
                <div key={label} className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 wrap-anywhere">
                    <bdi>{value}</bdi>
                  </dd>
                </div>
              ),
          )}
        </dl>
      )}
      {current && <RequestHistory action={action} detail={current} fr={fr} />}
      <div role="status" className="text-sm text-muted-foreground">
        {status !== "connected"
          ? fr
            ? "Reconnectez-vous pour vérifier le projet."
            : "Reconnect to check the project."
          : !canOperate
            ? fr
              ? "Seule une personne autorisée à gérer cet espace peut vérifier le projet."
              : "Someone with permission to operate this Space can check the project."
            : action.status !== "open"
              ? null
              : current === undefined
                ? fr
                  ? "Chargement de la demande…"
                  : "Loading request…"
                : current?.recheck === "legacy"
                  ? fr
                    ? "Ancienne demande. Les détails de la vérification initiale n’ont pas été conservés. Echo ne peut pas vérifier à nouveau une cible inconnue. Consultez chaque envoi et son résultat avant toute nouvelle demande."
                    : "Older request. The original project check was not saved, so Echo cannot recheck the target. Review each delivery and its outcome before making a new request."
                  : !recheckable
                    ? fr
                      ? "Vérification indisponible. La cible, la demande ou son accès ne peuvent pas être confirmés. Consultez l’historique de l’orchestrateur et vérifiez le résultat avant une nouvelle demande."
                      : "Check again is unavailable because the target, request or access could not be verified. Check Orchestrator history and the previous outcome before making a new request."
                    : paused
                      ? fr
                        ? "Reprenez l’automatisation avant de vérifier ce lancement."
                        : "Resume automation to check this launch."
                      : phase === "failed"
                        ? fr
                          ? "La demande ou ses accès ont pu changer. Vérifiez le rapport d’origine avant toute nouvelle demande."
                          : "The request or its access may have changed. Check the original report before making another request."
                        : phase === "ready"
                          ? fr
                            ? "Projet vérifié. Choisissez le dossier pour continuer."
                            : "Project verified. Choose the checkout to continue."
                          : phase === "blocked"
                            ? fr
                              ? "Vérification terminée. Le lancement reste bloqué."
                              : "Check complete. The launch is still blocked."
                            : null}
      </div>
      {readable && current === null && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRefresh((value) => value + 1)}
        >
          {fr ? "Recharger les détails" : "Reload details"}
        </Button>
      )}
      {recheckable && (
        <Button
          type="button"
          size="sm"
          disabled={!readable || paused || phase === "checking" || phase === "ready"}
          onClick={() => void check()}
        >
          {phase === "checking"
            ? fr
              ? "Vérification…"
              : "Checking…"
            : fr
              ? "Vérifier à nouveau"
              : "Check again"}
        </Button>
      )}
      {action.status === "open" && (
        <DiagnosticReport
          key={key}
          fr={fr}
          launch={{
            blocker: action.sourceRef,
            diagnostic: observed?.diagnostic,
            durationMs: observed?.durationMs,
            checkedAt: observed?.checkedAt,
            preflight: !!launchCheckOperation(action) && !!observed?.checkedAt,
          }}
        />
      )}
    </section>
  );
}
