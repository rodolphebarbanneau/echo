import {
  ECHO_RPC_METHODS,
  isIssueDraftAction,
  parsePublicGitHubIssueUrl,
  readIssueDrafts,
  type IssueReview,
  type IssueReviewSelection,
  type Action,
} from "@echo/contracts";
import { use, useEffect, useState } from "react";
import { EchoContext } from "../EchoProvider";
import { Button, toastManager } from "../t3";

const problems = {
  connection: [
    "Sign in with GitHub CLI on the host (gh auth login), then refresh. You can also use the manual form.",
    "Connectez-vous avec GitHub CLI sur l’hôte (gh auth login), puis actualisez. Le formulaire manuel reste disponible.",
  ],
  permission: [
    "GitHub denied access. Check the account and its issue permissions.",
    "GitHub a refusé l’accès. Vérifiez le compte et ses droits sur les tickets.",
  ],
  rate_limit: [
    "GitHub’s rate limit interrupted the duplicate check. Try again later.",
    "GitHub limite les requêtes. La recherche de doublons est incomplète. Réessayez plus tard.",
  ],
  unavailable: [
    "Cannot verify that this public repository accepts issues.",
    "Impossible de vérifier si ce dépôt public accepte des tickets.",
  ],
  incomplete: [
    "Partial duplicate check. Only the 100 most recently updated issues and pull requests in each state were checked.",
    "Recherche partielle parmi les 100 derniers tickets et pull requests mis à jour dans chaque état.",
  ],
  paused: [
    "Automation is paused. You can still check existing deliveries.",
    "L’automatisation est en pause. Vous pouvez vérifier les publications existantes.",
  ],
} as const;

type Uncertain = readonly { index: number; url: string | null }[];

function PendingSubmissions({ action, fr }: { action: Action; fr: boolean }) {
  const rpc = use(EchoContext)?.rpc;
  const [results, setResults] = useState<Uncertain | null>([]);
  useEffect(() => {
    if (!rpc) return;
    let active = true;
    void rpc<Uncertain>(ECHO_RPC_METHODS.actionsIssueAttempts, { actionId: action.id }).then(
      (rows) => {
        if (active) setResults(Array.isArray(rows) ? rows : null);
      },
      () => {
        if (active) setResults(null);
      },
    );
    return () => {
      active = false;
    };
  }, [action.id, rpc]);
  if (!results)
    return (
      <p role="alert">
        {fr
          ? "Historique d’envoi indisponible. Vérifiez les tickets sur GitHub avant de publier."
          : "Submission history unavailable. Check GitHub before posting."}
      </p>
    );
  if (!results.length) return null;
  const drafts = readIssueDrafts(action);
  return (
    <div role="alert" className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3">
      <p>
        {fr
          ? "GitHub a peut-être déjà reçu ces tickets. Vérifiez le compte et les doublons avant toute publication manuelle."
          : "GitHub may already have received these issues. Check the account and duplicates before posting manually."}
      </p>
      {results.map(({ index, url }) => {
        const draft = drafts[index];
        if (!draft) return null;
        const link = url && parsePublicGitHubIssueUrl(url, draft.repository);
        return (
          <p key={index} className="wrap-anywhere">
            {draft.title}{" "}
            {link && (
              <a className="underline" target="_blank" rel="noopener noreferrer" href={link.url}>
                {link.url}
              </a>
            )}
          </p>
        );
      })}
    </div>
  );
}

export function IssuePublicationReview({
  action,
  fr,
  disabled,
  onActive,
  onBusy,
}: {
  action: Action;
  fr: boolean;
  disabled: boolean;
  onActive: (value: boolean) => void;
  onBusy: (value: boolean) => void;
}) {
  const echo = use(EchoContext);
  const [review, setReview] = useState<IssueReview | null>(null);
  const [related, setRelated] = useState(false);
  const [choices, setChoices] = useState<ReadonlyMap<string, IssueReviewSelection>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!echo) return null;
  const eligible = Array.from(echo.state.actions.values()).filter(
    (a) =>
      a.id !== action.id &&
      a.spaceId === action.spaceId &&
      a.sourceRef?.toLowerCase() === action.sourceRef?.toLowerCase() &&
      (a.status === "open" || a.status === "snoozed") &&
      isIssueDraftAction(a),
  );
  const locked = busy || disabled;
  async function check(submit: boolean, include = related) {
    if (locked || !echo) return;
    setBusy(true);
    onBusy(true);
    setError(false);
    const payload = { actionId: action.id, related: include };
    try {
      const result = submit
        ? await echo.mutate<IssueReview>(ECHO_RPC_METHODS.actionsIssueSubmit, {
            ...payload,
            selection: [...choices.values()],
            locale: fr ? "fr" : "en",
          })
        : await echo.rpc<IssueReview>(ECHO_RPC_METHODS.actionsIssueReview, payload);
      if (!result?.items || result.repository !== action.sourceRef) throw new Error();
      onActive(!!result.account && (!result.problem || result.problem === "incomplete"));
      setRelated(include);
      setReview(result);
      setChoices(new Map());
      if (submit) {
        const selected = result.items.filter((i) => choices.has(i.actionId + "/" + i.index));
        const count = selected.filter((i) => i.status === "verified").length;
        const remaining = choices.size - count;
        toastManager.add({
          type: remaining ? "info" : "success",
          title: remaining
            ? fr
              ? `${count} vérifiés, ${remaining} à examiner`
              : `${count} verified, ${remaining} to review`
            : fr
              ? "Publications vérifiées sur GitHub"
              : "GitHub publications verified",
          ...(remaining
            ? {
                description: fr
                  ? "Les brouillons non vérifiés restent disponibles dans les Actions."
                  : "Check the remaining draft reviews in Actions.",
              }
            : {}),
        });
      }
    } catch {
      onActive(false);
      setError(true);
      setChoices(new Map());
      setReview(null);
    } finally {
      onBusy(false);
      setBusy(false);
    }
  }
  const publishing = [...choices.values()].filter((i) => i.operation === "publish").length;
  const matching = choices.size - publishing;
  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locked}
          onClick={() => void check(false)}
        >
          {busy
            ? fr
              ? "Vérification…"
              : "Checking…"
            : review
              ? fr
                ? "Actualiser"
                : "Refresh"
              : fr
                ? "Vérifier le compte et les doublons"
                : "Check account and duplicates"}
        </Button>
        {eligible.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => void check(false, !related)}
          >
            {related
              ? fr
                ? "Ce brouillon uniquement"
                : "Only this review"
              : (fr ? "Examiner aussi les autres brouillons" : "Include other draft reviews") +
                " (" +
                eligible.length +
                ")"}
          </Button>
        )}
      </div>
      {!review && !busy && <PendingSubmissions action={action} fr={fr} />}
      {!review && (
        <p className="text-muted-foreground">
          {fr
            ? "Utilise le compte GitHub CLI actif de l’hôte. Aucun envoi sans votre confirmation."
            : "Uses the host’s active GitHub CLI account. Nothing is posted until you confirm."}
        </p>
      )}
      {error && (
        <p role="alert">
          {fr
            ? "Actualisez pour vérifier les résultats avant de réessayer."
            : "Refresh to check delivery before trying again."}
        </p>
      )}
      {review && (
        <section aria-live="polite" className="space-y-2 rounded-lg border p-3">
          {review.account && (
            <p className="font-medium wrap-anywhere">
              @{review.account} · {review.repository}
            </p>
          )}
          {review.problem && (
            <p className="text-warning-foreground">{problems[review.problem][fr ? 1 : 0]}</p>
          )}
          <p>
            {review.items.filter((i) => i.status === "verified" || i.status === "recorded").length}{" "}
            / {review.items.length} {fr ? "traités" : "recorded"}
          </p>
          {review.items.map((item) => {
            const id = item.actionId + "/" + item.index;
            const link = item.url ?? item.match;
            const match = !!link || item.status === "unknown";
            const chosen = choices.has(id);
            const done = item.status === "verified" || item.status === "recorded";
            const blocked =
              done ||
              item.status === "changed" ||
              item.status === "stopped" ||
              item.detail === "overlap" ||
              item.detail === "duplicate" ||
              !review.account ||
              (review.problem !== null &&
                review.problem !== "incomplete" &&
                !(match && review.problem === "paused"));
            return (
              <div key={id} className="space-y-1.5 border-t pt-2">
                <label className="flex items-start gap-2 leading-snug">
                  {!done && (
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      disabled={locked || blocked}
                      checked={chosen}
                      onChange={() => {
                        const next = new Map(choices);
                        if (chosen) next.delete(id);
                        else
                          next.set(id, {
                            actionId: item.actionId,
                            index: item.index,
                            approval: item.approval,
                            operation: match ? "match" : "publish",
                            ...(link ? { url: link } : {}),
                          });
                        setChoices(next);
                      }}
                    />
                  )}
                  <span className="font-semibold wrap-anywhere">{item.title}</span>
                </label>
                {item.body.length > 480 && review.items.length > 1 ? (
                  <details>
                    <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                      {fr ? "Lire le texte intégral" : "Read full issue body"}
                    </summary>
                    <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{item.body}</p>
                  </details>
                ) : (
                  <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    {item.body}
                  </p>
                )}
                {item.status === "recorded" && (
                  <p>
                    {fr
                      ? "Lien fourni manuellement. Contenu non vérifié."
                      : "Manually recorded link. Content unverified."}
                  </p>
                )}
                {item.status === "verified" && (
                  <p>
                    {fr
                      ? "Compte, dépôt et contenu vérifiés."
                      : "Account, repository and content verified."}
                  </p>
                )}
                {item.detail === "overlap" && (
                  <p>
                    {fr
                      ? "Un autre brouillon suit déjà cette publication. Vérifiez son résultat avant de continuer."
                      : "Another draft already tracks this submission. Check its result before continuing."}
                  </p>
                )}
                {item.detail === "duplicate" && (
                  <p>
                    {fr
                      ? "Le même texte existe déjà. Vérifiez les liens avant d’enregistrer le bon ticket manuellement."
                      : "Identical content already exists. Review the links and record the right issue manually."}
                  </p>
                )}
                {item.status === "unknown" && (
                  <p>
                    {fr
                      ? "Envoi incertain. Vérifier sans renvoyer."
                      : "Delivery uncertain. Check without resending."}
                  </p>
                )}
                {item.status === "changed" && (
                  <p>
                    {fr
                      ? "Les détails ont changé. Actualisez avant de confirmer."
                      : "Details changed. Refresh before approving."}
                  </p>
                )}
                {item.status === "failed" && item.detail && Object.hasOwn(problems, item.detail) ? (
                  <p>{problems[item.detail as keyof typeof problems][fr ? 1 : 0]}</p>
                ) : (
                  item.status === "failed" && (
                    <p>
                      {fr
                        ? "Envoi refusé. Vérifiez les droits avant de réessayer."
                        : "Submission refused. Check permissions before retrying."}
                    </p>
                  )
                )}
                {item.detail === "unmatched" && (
                  <p>
                    {fr
                      ? "Correspondance non vérifiée. Le brouillon reste ouvert."
                      : "No verified match. This draft stays open."}
                  </p>
                )}
                {link && (
                  <a
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block underline wrap-anywhere"
                  >
                    {done
                      ? fr
                        ? "Enregistré"
                        : "Recorded"
                      : fr
                        ? "Vérifier sans publier"
                        : "Check without posting"}{" "}
                    · {link}
                  </a>
                )}
                {item.duplicates
                  .filter((url) => url !== link)
                  .map((url) => (
                    <a
                      key={url}
                      className="block underline wrap-anywhere"
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {fr ? "Doublon possible" : "Possible duplicate"} · {url}
                    </a>
                  ))}
              </div>
            );
          })}
          {choices.size > 0 && (
            <p>
              {fr
                ? "Seuls les textes cochés pour publication deviendront publics."
                : "Only drafts selected for publication will be posted publicly."}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={locked || choices.size === 0}
              onClick={() => void check(true)}
            >
              {[
                publishing
                  ? (fr ? "Publier sur GitHub" : "Publish on GitHub") + " (" + publishing + ")"
                  : "",
                matching
                  ? (fr ? "Vérifier sans renvoyer" : "Verify without resending") +
                    " (" +
                    matching +
                    ")"
                  : "",
              ]
                .filter(Boolean)
                .join(" · ") || (fr ? "Choisir les tickets" : "Select issues")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setReview(null);
                onActive(false);
                setRelated(false);
                setChoices(new Map());
              }}
            >
              {fr ? "Annuler" : "Cancel"}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
