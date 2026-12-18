import {
  ECHO_RPC_METHODS,
  ISSUE_DRAFT_OPTION_CONFIRM,
  ISSUE_DRAFT_OPTION_DISMISS,
  parsePublicGitHubIssueUrl,
  readIssueDrafts,
  recordedIssueLinks,
  readIssuePublicationReceipt,
  type Action,
  type ActionLocale,
} from "@echo/contracts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { use, useId, useState } from "react";
import { IssuePublicationReview } from "./IssuePublicationReview";
import { EchoContext } from "../EchoProvider";
import { Button, Input, toastManager, useEnvironmentScopeDenied } from "../t3";

function issueDraftPanelCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      sectionLabel: "Publication de tickets GitHub",
      destinationLabel: "Destination publique",
      neverAutoPost:
        "Echo ne publie jamais automatiquement sur GitHub. Choisissez les tickets à publier ici ou publiez-les vous-même et confirmez les liens.",
      redactedNotice:
        "Des valeurs sensibles, chemins locaux ou URL privées ont été masqués dans ce brouillon.",
      duplicatesHeading: "Vérifier les doublons",
      browseIssues: "Consulter les tickets existants",
      noSuppliedDuplicates:
        "Vérifiez les tickets existants sur GitHub avant de publier afin d’éviter un doublon.",
      draftHeading: "Brouillon à relire",
      titleLabel: "Titre",
      bodyLabel: "Description",
      copyTitle: "Copier le titre",
      copyBody: "Copier le texte",
      copied: "Copié",
      copyFailed: "Impossible de copier dans le presse-papiers.",
      openNewIssue: "Ouvrir le formulaire GitHub vierge",
      openNewIssueNote:
        "Ouvre GitHub sans transmettre le brouillon dans l’URL. Collez-y le titre et le texte copiés.",
      urlLabel: "URL publique du ticket publié",
      urlHelp:
        "Echo vérifie le lien sur GitHub sans se connecter à un compte. Si GitHub ne répond pas, le lien sera enregistré comme non vérifié.",
      confirmationFailed:
        "Echo n’a pas pu confirmer ce lien. Actualisez la page et vérifiez le ticket sur GitHub avant de réessayer.",
      confirmButton: "Confirmer le ticket publié",
      confirmingButton: "Vérification…",
      dismissButton: "Ne pas publier",
      operateDenied: "L’accès orchestration:operate est requis pour enregistrer cette décision.",
      invalidUrl: (canonical: string, owner: string, repo: string) =>
        `Saisissez une URL publique de ticket GitHub pour ${canonical} (ex. https://github.com/${owner}/${repo}/issues/123), sans paramètres d’URL.`,
      verifiedToastTitle: "Existence du ticket vérifiée",
      unverifiedToastTitle: "URL du ticket enregistrée (non vérifiée)",
      fallbackDraftInvalid: "Les détails de ce brouillon de ticket sont indisponibles.",
    };
  }
  return {
    sectionLabel: "GitHub issue publication",
    destinationLabel: "Public destination",
    neverAutoPost:
      "Echo never posts to GitHub automatically. Review and publish selected drafts here, or post manually and confirm the URL.",
    redactedNotice: "Sensitive values, local paths, or private URLs were redacted from this draft.",
    duplicatesHeading: "Check for duplicates",
    browseIssues: "Browse existing issues",
    noSuppliedDuplicates: "Check existing issues on GitHub before posting to avoid duplicates.",
    draftHeading: "Review the draft",
    titleLabel: "Title",
    bodyLabel: "Body",
    copyTitle: "Copy title",
    copyBody: "Copy body",
    copied: "Copied",
    copyFailed: "Couldn’t copy to clipboard.",
    openNewIssue: "Open blank GitHub issue form",
    openNewIssueNote:
      "Opens GitHub without sending draft data in the URL. Paste the copied title and body there.",
    urlLabel: "Published public issue URL",
    urlHelp:
      "Echo checks the link on GitHub without signing in. If GitHub does not respond, the link will be recorded as unverified.",
    confirmationFailed:
      "Echo could not confirm this link. Refresh and check the issue on GitHub before trying again.",
    confirmButton: "Confirm published issue",
    confirmingButton: "Verifying…",
    dismissButton: "Do not publish",
    operateDenied: "orchestration:operate access is required to record this decision.",
    invalidUrl: (canonical: string, owner: string, repo: string) =>
      `Enter a valid public GitHub issue URL for ${canonical} (for example, https://github.com/${owner}/${repo}/issues/123) without query parameters.`,
    verifiedToastTitle: "Issue URL verified",
    unverifiedToastTitle: "Published issue URL saved (unverified)",
    fallbackDraftInvalid: "Details for this issue draft are unavailable.",
  };
}

/**
 * Explicit human-in-the-loop review and publication panel for public GitHub issues.
 * Never posts automatically and never includes draft content in outbound URLs.
 */
export function IssueDraftPanel({
  action,
  disabled,
  locale,
  onChoose,
  onConfirmPublished,
}: {
  readonly action: Action;
  readonly disabled: boolean;
  readonly locale: ActionLocale;
  readonly onChoose: (optionId: string) => void;
  readonly onConfirmPublished?: (publishedUrl: string) => Promise<void> | void;
}) {
  const copy = issueDraftPanelCopy(locale);
  const drafts = readIssueDrafts(action);
  const links = recordedIssueLinks(action);
  const [selected, setSelected] = useState(0);
  const [reviewActive, setReviewActive] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const batch = drafts.length > 1;
  const draft =
    drafts.find((d) => d.index === selected && !links.some((i) => i.index === selected)) ??
    drafts.find((d) => !links.some((i) => i.index === d.index));
  const echo = use(EchoContext);
  const operateDenied = useEnvironmentScopeDenied(
    echo?.activeHostEnvironmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const urlInputId = useId();
  const [urlInput, setUrlInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedField, setCopiedField] = useState<"title" | "body" | null>(null);

  if (!draft) {
    return (
      <section
        aria-label={copy.sectionLabel}
        className="space-y-3 rounded-xl border border-border bg-card p-4"
      >
        <p className="text-sm text-muted-foreground">{copy.fallbackDraftInvalid}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || operateDenied}
          onClick={() => onChoose(ISSUE_DRAFT_OPTION_DISMISS)}
        >
          {batch
            ? locale === "fr"
              ? "Fermer les brouillons restants"
              : "Close remaining drafts"
            : copy.dismissButton}
        </Button>
      </section>
    );
  }

  const canSubmitConfirmation = Boolean(onConfirmPublished || echo);
  const controlsDisabled = disabled || operateDenied || submitting || reviewBusy;

  async function handleCopy(field: "title" | "body", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((current) => (current === field ? null : current));
      }, 2000);
    } catch {
      toastManager.add({ title: copy.copyFailed, type: "error" });
    }
  }

  async function handleConfirmSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (controlsDisabled || !canSubmitConfirmation || !draft) return;
    const parsed = parsePublicGitHubIssueUrl(urlInput, draft.repository);
    if (!parsed) {
      setError(
        copy.invalidUrl(draft.repository.canonical, draft.repository.owner, draft.repository.repo),
      );
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      if (onConfirmPublished && !batch) {
        await onConfirmPublished(parsed.url);
      } else if (echo) {
        const saved = await echo.mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
          actionId: action.id,
          resolution: {
            optionId: ISSUE_DRAFT_OPTION_CONFIRM,
            note: parsed.url,
            ...(batch ? { answers: { index: String(draft.index) } } : {}),
            locale,
          },
        });
        if (batch) {
          if (
            saved.id !== action.id ||
            !recordedIssueLinks(saved).some((i) => i.index === draft.index && i.url === parsed.url)
          )
            setError(copy.confirmationFailed);
          else setUrlInput("");
          return;
        }
        const receipt = readIssuePublicationReceipt(saved);
        if (
          saved.id !== action.id ||
          receipt?.status !== "confirmed" ||
          receipt.url !== parsed.url
        ) {
          setError(copy.confirmationFailed);
          return;
        }
        toastManager.add({
          title:
            receipt.verification === "verified"
              ? copy.verifiedToastTitle
              : copy.unverifiedToastTitle,
          type: "success",
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label={copy.sectionLabel}
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4"
    >
      {/* Destination & safety notice */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
          <ShieldCheckIcon className="size-4 shrink-0" aria-hidden="true" />
          <span>{copy.destinationLabel}:</span>
          <code className="min-w-0 rounded bg-muted px-1.5 py-0.5 font-mono wrap-anywhere text-foreground">
            <bdi>{draft.repository.canonical}</bdi>
          </code>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{copy.neverAutoPost}</p>
        {draft.redacted ? (
          <p
            role="note"
            className="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-2 text-xs text-warning-foreground"
          >
            <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{copy.redactedNotice}</span>
          </p>
        ) : null}
      </div>

      <IssuePublicationReview
        key={JSON.stringify([echo?.activeHostEnvironmentId, action.id, action.createdAt])}
        action={action}
        fr={locale === "fr"}
        disabled={disabled || operateDenied || submitting}
        onActive={setReviewActive}
        onBusy={setReviewBusy}
      />
      {reviewActive ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={controlsDisabled}
          onClick={() => setReviewActive(false)}
        >
          {locale === "fr" ? "Afficher le formulaire manuel" : "Show manual form"}
        </Button>
      ) : (
        <>
          {batch && (
            <div className="space-y-2 border-t pt-3">
              <h3 className="text-sm font-semibold">
                {locale === "fr" ? "Publication manuelle" : "Manual publication"}
              </h3>
              <div className="flex flex-col items-start gap-1">
                {drafts.map((d) => {
                  const link = links.find((i) => i.index === d.index);
                  return link ? (
                    <a
                      key={d.index}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs underline"
                    >
                      {d.title} ↗
                    </a>
                  ) : (
                    <button
                      key={d.index}
                      className="text-left text-xs wrap-anywhere aria-pressed:font-bold"
                      type="button"
                      disabled={controlsDisabled}
                      aria-pressed={draft.index === d.index}
                      onClick={() => {
                        setSelected(d.index);
                        setError(null);
                        setUrlInput("");
                      }}
                    >
                      {d.index + 1}. {d.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {/* Duplicate checking links */}
          <div className="space-y-2 rounded-lg border border-border/80 bg-muted/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">{copy.duplicatesHeading}</h3>
              <a
                href={draft.repository.issuesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline"
              >
                <span>{copy.browseIssues}</span>
                <ExternalLinkIcon className="size-3" aria-hidden="true" />
              </a>
            </div>
            {draft.possibleDuplicates.length > 0 ? (
              <ul className="space-y-1 text-xs">
                {draft.possibleDuplicates.map((duplicate) => (
                  <li key={duplicate.number} className="min-w-0">
                    <a
                      href={duplicate.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-full items-center gap-1.5 text-foreground underline-offset-4 hover:underline"
                    >
                      <span className="shrink-0 font-mono text-muted-foreground">
                        #{duplicate.number}
                      </span>
                      <span className="truncate">
                        <bdi>{duplicate.title ?? duplicate.url}</bdi>
                      </span>
                      <ExternalLinkIcon
                        className="size-3 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">{copy.noSuppliedDuplicates}</p>
            )}
          </div>

          {/* Reviewed draft copy */}
          <div className="space-y-3 rounded-lg border border-border/80 bg-background/60 p-3">
            <h3 className="text-xs font-semibold text-foreground">{copy.draftHeading}</h3>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                  {copy.titleLabel}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleCopy("title", draft.title)}
                >
                  {copiedField === "title" ? (
                    <CheckIcon className="size-3" aria-hidden="true" />
                  ) : (
                    <CopyIcon className="size-3" aria-hidden="true" />
                  )}
                  <span>{copiedField === "title" ? copy.copied : copy.copyTitle}</span>
                </Button>
              </div>
              <p className="rounded-md border border-border/70 bg-muted/40 px-2.5 py-2 text-sm font-medium wrap-anywhere text-foreground">
                <bdi>{draft.title}</bdi>
              </p>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                  {copy.bodyLabel}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleCopy("body", draft.body)}
                >
                  {copiedField === "body" ? (
                    <CheckIcon className="size-3" aria-hidden="true" />
                  ) : (
                    <CopyIcon className="size-3" aria-hidden="true" />
                  )}
                  <span>{copiedField === "body" ? copy.copied : copy.copyBody}</span>
                </Button>
              </div>
              <pre className="max-h-60 overflow-y-auto rounded-md border border-border/70 bg-muted/40 p-2.5 font-sans text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
                {draft.body}
              </pre>
            </div>

            <div className="space-y-1 pt-1">
              <a
                href={draft.repository.newIssueUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
              >
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                <span>{copy.openNewIssue}</span>
              </a>
              <p className="text-2xs leading-relaxed text-muted-foreground">
                {copy.openNewIssueNote}
              </p>
            </div>
          </div>

          {/* Confirm published issue URL */}
          <form
            noValidate
            onSubmit={(event) => void handleConfirmSubmit(event)}
            className="space-y-2.5"
          >
            <div className="space-y-1">
              <label htmlFor={urlInputId} className="block text-xs font-semibold text-foreground">
                {copy.urlLabel}
              </label>
              <Input
                id={urlInputId}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={`https://github.com/${draft.repository.owner}/${draft.repository.repo}/issues/123`}
                value={urlInput}
                disabled={controlsDisabled || !canSubmitConfirmation}
                aria-invalid={error !== null}
                onChange={(event) => {
                  setUrlInput(event.target.value);
                  if (error) setError(null);
                }}
              />
              <p className="text-2xs leading-relaxed text-muted-foreground">{copy.urlHelp}</p>
            </div>

            {operateDenied ? (
              <p role="note" className="text-xs text-warning-foreground">
                {copy.operateDenied}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-xs text-destructive-foreground">
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={controlsDisabled || !canSubmitConfirmation || !urlInput.trim()}
              >
                {submitting ? copy.confirmingButton : copy.confirmButton}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={controlsDisabled}
                onClick={() => onChoose(ISSUE_DRAFT_OPTION_DISMISS)}
              >
                {batch
                  ? locale === "fr"
                    ? "Fermer les brouillons restants"
                    : "Close remaining drafts"
                  : copy.dismissButton}
              </Button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
