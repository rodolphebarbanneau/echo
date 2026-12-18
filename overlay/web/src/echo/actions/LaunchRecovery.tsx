import { ECHO_RPC_METHODS, type Action, type LaunchCheck } from "@echo/contracts";
import { useEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import { Button } from "../t3";
import { DiagnosticReport } from "../settings/DiagnosticReport";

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
  const { rpc, mutate, state, status } = useEcho();
  const { members, hello, environments } = state;
  const key = action.dedupeKey;
  const [detail, setDetail] = useState<{
    key: string;
    value: LaunchCheck | null;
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
      if (active) setDetail({ key, value, members, environments, hello, rpc });
    }
    void rpc<LaunchCheck>(ECHO_RPC_METHODS.actionsLaunchCheck, { actionId }).then(finish, () =>
      finish(null),
    );
    return () => {
      active = false;
    };
  }, [rpc, actionId, readable, members, environments, hello, key]);
  async function check() {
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
    }
  }
  const lines = [
    [
      fr ? "Dernière vérification" : "Last checked",
      current?.checkedAt ? new Date(current.checkedAt).toLocaleString(fr ? "fr" : "en") : undefined,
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
      <div role="status" className="text-sm text-muted-foreground">
        {!canOperate
          ? fr
            ? "Seule une personne autorisée à gérer cet espace peut vérifier le projet."
            : "Someone with permission to operate this Space can check the project."
          : !readable
            ? fr
              ? "Reconnectez-vous pour vérifier le projet."
              : "Reconnect to check the project."
            : paused
              ? fr
                ? "Reprenez l’automatisation avant de vérifier ce lancement."
                : "Resume automation to check this launch."
              : phase === "failed" || current === null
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
      {canOperate && (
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
      <DiagnosticReport
        fr={fr}
        launch={{
          blocker: action.sourceRef,
          diagnostic: current?.diagnostic,
          durationMs: current?.durationMs,
        }}
      />
    </section>
  );
}
