import {
  EchoRpcError,
  ISSUE_DRAFT_OPTION_CONFIRM,
  ISSUE_DRAFT_OPTION_DISMISS,
  isIssueDraftAction,
  issueDraftVerificationBlock,
  issueDraftVerificationNote,
  parsePublicGitHubIssueUrl,
  parsePublicGitHubRepository,
  type Action,
  type ActionLocale,
  type ActionResolution,
  type SpaceId,
} from "@echo/contracts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { nowIso } from "../time.ts";
import {
  verifyPublicGitHubIssue,
  type PublicGitHubIssueVerifier,
} from "./publicGitHubIssueVerify.ts";

interface IssueDraftResolveServices {
  readonly store: OrchestrationStore;
  readonly wakeDispatcher: WakeDispatcher;
  readonly metrics: { wakesEnqueued: number };
  readonly verifyPublicGitHubIssue?: PublicGitHubIssueVerifier;
}

interface IssueDraftResolveInput {
  readonly action: Action;
  readonly actor: string;
  readonly method: string;
  readonly payload: Record<string, unknown>;
  readonly resolution: ActionResolution;
  readonly saveRuleText: string;
}

function invalidDraftInput(locale: ActionLocale, en: string, fr: string): EchoRpcError {
  return new EchoRpcError({
    code: "invalid_input",
    reason: locale === "fr" ? fr : en,
  });
}

export async function resolveIssueDraftAction(
  services: IssueDraftResolveServices,
  input: IssueDraftResolveInput,
): Promise<Action> {
  const { store, wakeDispatcher, metrics } = services;
  const { action, actor, method, payload, resolution, saveRuleText } = input;
  // Verification adds a server-authored rationale. Compare a retry with the
  // original submission, never with the enriched response.
  function remember(receipt: Action) {
    if (typeof payload.mutationId === "string" && payload.mutationId)
      store.mutations.saveCachedMutation(payload.mutationId, method, actor, {
        requestDigest: sha256Hex(canonicalJson(payload)),
        receipt,
      });
  }
  const locale: ActionLocale =
    resolution.locale ??
    resolveServerActionLocale(store, {
      spaceId: action.spaceId,
      fallbackAction: action,
    });

  if (!action.spaceId || store.getSpace(action.spaceId)?.status !== "active") {
    throw new EchoRpcError({
      code: "conflict",
      reason: locale === "fr" ? "Cet espace n’est plus actif." : "This Space is no longer active.",
    });
  }

  const repository = action.sourceRef ? parsePublicGitHubRepository(action.sourceRef) : null;
  if (!repository) {
    throw new EchoRpcError({
      code: "conflict",
      reason:
        locale === "fr"
          ? "La destination de ce brouillon est invalide."
          : "This issue draft destination is invalid.",
    });
  }

  const optionId = resolution.optionId;
  const validOption =
    optionId === ISSUE_DRAFT_OPTION_CONFIRM || optionId === ISSUE_DRAFT_OPTION_DISMISS;
  const hasDisallowedResolutionField = Object.keys(resolution).some(
    (key) => key !== "optionId" && key !== "note" && key !== "locale",
  );
  if (
    !validOption ||
    !action.options.some((opt) => opt.id === optionId) ||
    saveRuleText ||
    hasDisallowedResolutionField ||
    payload.reportVersion !== undefined ||
    payload.reportCommand !== undefined ||
    payload.expectedDecision !== undefined ||
    payload.expectedReviewRevision !== undefined ||
    payload.recoveryVersion !== undefined
  ) {
    throw invalidDraftInput(
      locale,
      "Confirm the published public issue URL or choose not to publish.",
      "Confirmez l’URL publique du ticket publié ou choisissez de ne pas publier.",
    );
  }

  if (optionId === ISSUE_DRAFT_OPTION_DISMISS) {
    if (resolution.note !== undefined && resolution.note.trim().length > 0) {
      throw invalidDraftInput(
        locale,
        "Do not attach a URL when cancelling an unpublished draft.",
        "Ne joignez pas d’URL lors de l’annulation d’un brouillon non publié.",
      );
    }
    const { saved, pending } = store.atomic(() => {
      const current = store.actions.getAction(action.id);
      if (
        !current ||
        !isIssueDraftAction(current) ||
        current.status !== action.status ||
        current.dedupeKey !== action.dedupeKey ||
        current.sourceRef !== action.sourceRef ||
        !current.spaceId ||
        store.getSpace(current.spaceId)?.status !== "active"
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason:
            locale === "fr"
              ? "Ce brouillon a changé. Actualisez avant de répondre."
              : "This issue draft changed. Refresh before answering.",
        });
      }
      const updated = store.actions.updateAction(
        actor,
        {
          ...current,
          status: "resolved",
          snoozedUntil: null,
          resolvedBy: "user",
          resolution: {
            optionId: ISSUE_DRAFT_OPTION_DISMISS,
            ...(resolution.locale ? { locale: resolution.locale } : {}),
          },
          resolvedAt: nowIso(),
        },
        "action.resolved",
      );
      const wakeReason =
        `Action [${updated.id}] resolved by user. The user chose not to publish the prepared GitHub issue draft for ${repository.canonical}. ` +
        `No issue was posted. Do not recreate or submit this draft unless requested.`;
      const pendingWake = {
        spaceId: current.spaceId as SpaceId,
        reason: wakeReason,
        receipt: store.queueWake(current.spaceId, wakeReason, []),
      };
      remember(updated);
      return { saved: updated, pending: pendingWake };
    });
    wakeDispatcher.enqueueWake(pending);
    metrics.wakesEnqueued++;
    return saved;
  }

  // Confirming a published public issue URL matching the target repository.
  const rawUrl = typeof resolution.note === "string" ? resolution.note.trim() : "";
  const link = parsePublicGitHubIssueUrl(rawUrl, repository);
  if (!link) {
    throw invalidDraftInput(
      locale,
      `Enter a valid public GitHub issue URL for ${repository.canonical} (for example, https://github.com/${repository.owner}/${repository.repo}/issues/123) without query parameters.`,
      `Saisissez une URL publique de ticket GitHub valide pour ${repository.canonical} (par exemple, https://github.com/${repository.owner}/${repository.repo}/issues/123) sans paramètres d’URL.`,
    );
  }

  const verify = services.verifyPublicGitHubIssue ?? verifyPublicGitHubIssue;
  const verification = await verify(repository, link);
  if (verification.status === "invalid") {
    if (verification.reason === "pull_request") {
      throw invalidDraftInput(
        locale,
        "That URL points to a pull request rather than a public issue. Paste the published issue URL instead.",
        "Cette URL pointe vers une pull request et non un ticket public. Collez l’URL du ticket publié.",
      );
    }
    if (verification.reason === "not_found") {
      throw invalidDraftInput(
        locale,
        `GitHub did not find a public issue at ${link.url}. Check the URL and repository visibility before confirming.`,
        `GitHub n’a pas trouvé de ticket public à l’adresse ${link.url}. Vérifiez l’URL et la visibilité du dépôt avant de confirmer.`,
      );
    }
    throw invalidDraftInput(
      locale,
      `GitHub returned a different issue target than ${link.url}. Verify the canonical public issue URL before confirming.`,
      `GitHub a renvoyé une cible différente de ${link.url}. Vérifiez l’URL publique canonique du ticket avant de confirmer.`,
    );
  }

  const rationale =
    verification.status === "verified"
      ? issueDraftVerificationNote(
          { verification: "verified", url: verification.url, state: verification.state },
          locale,
        )
      : issueDraftVerificationNote(
          { verification: "unverified", url: link.url, reason: verification.reason },
          locale,
        );

  const receiptBlock =
    verification.status === "verified"
      ? issueDraftVerificationBlock({
          verification: "verified",
          link,
          state: verification.state,
          checkedAt: verification.verifiedAt,
          locale,
        })
      : issueDraftVerificationBlock({
          verification: "unverified",
          link,
          reason: verification.reason,
          checkedAt: verification.checkedAt,
          locale,
        });

  const { saved, pending } = store.atomic(() => {
    const current = store.actions.getAction(action.id);
    if (
      !current ||
      !isIssueDraftAction(current) ||
      current.status !== action.status ||
      current.dedupeKey !== action.dedupeKey ||
      current.sourceRef !== action.sourceRef ||
      !current.spaceId ||
      store.getSpace(current.spaceId)?.status !== "active"
    ) {
      throw new EchoRpcError({
        code: "conflict",
        reason:
          locale === "fr"
            ? "Ce brouillon a changé. Actualisez avant de confirmer."
            : "This issue draft changed. Refresh before confirming.",
      });
    }
    const updated = store.actions.updateAction(
      actor,
      {
        ...current,
        status: "resolved",
        snoozedUntil: null,
        resolvedBy: "user",
        resolution: {
          optionId: ISSUE_DRAFT_OPTION_CONFIRM,
          note: link.url,
          rationale,
          ...(resolution.locale ? { locale: resolution.locale } : {}),
        },
        evidence: [...current.evidence, receiptBlock],
        resolvedAt: nowIso(),
      },
      "action.resolved",
    );
    const wakeReason =
      verification.status === "verified"
        ? `Action [${updated.id}] resolved by user. Public GitHub issue confirmed and independently verified via anonymous GET for ${repository.canonical}: ${link.url} (state: ${verification.state}). Read echo_read_action for issuePublication details. Do not prepare or submit a duplicate issue.`
        : `Action [${updated.id}] resolved by user. User confirmed public GitHub issue URL for ${repository.canonical}: ${link.url}, but independent anonymous GET verification was unavailable (${verification.reason}). Treat the URL as user-confirmed only (not independently verified) and do not submit a duplicate issue without checking.`;
    const pendingWake = {
      spaceId: current.spaceId as SpaceId,
      reason: wakeReason,
      receipt: store.queueWake(current.spaceId, wakeReason, []),
    };
    remember(updated);
    return { saved: updated, pending: pendingWake };
  });

  wakeDispatcher.enqueueWake(pending);
  metrics.wakesEnqueued++;
  return saved;
}
