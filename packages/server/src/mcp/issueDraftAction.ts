import {
  EchoRpcError,
  ISSUE_DRAFT_OPTION_CONFIRM,
  ISSUE_DRAFT_OPTION_DISMISS,
  isIssueDraftAction,
  readIssueDrafts,
  recordedIssueLinks,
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
import { conflictsWithIssueReference } from "../engine/IssueDelivery.ts";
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
    action.conversationLocale ??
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
  const drafts = readIssueDrafts(action);
  const batch = drafts.length > 1;
  const index = Number(resolution.answers?.index);
  const hasDisallowedResolutionField = Object.keys(resolution).some(
    (key) =>
      key !== "optionId" &&
      key !== "note" &&
      key !== "locale" &&
      !(
        key === "answers" &&
        batch &&
        optionId === ISSUE_DRAFT_OPTION_CONFIRM &&
        Object.keys(resolution.answers ?? {}).length === 1
      ),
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
            locale,
          },
          resolvedAt: nowIso(),
        },
        "action.resolved",
      );
      const wakeReason =
        `Action [${updated.id}] resolved by user. The user chose not to publish the prepared GitHub issue draft for ${repository.canonical}. ` +
        `This closes the local review only. External publication status is unchanged. Do not recreate or submit this draft unless requested.`;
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

  if (batch && (!Number.isInteger(index) || !drafts[index]))
    throw invalidDraftInput(
      locale,
      "Review the individual issues in this group.",
      "Vérifiez chaque ticket du groupe.",
    );
  const checkReference = (spaceId: SpaceId) => {
    if (conflictsWithIssueReference(store, spaceId, action.id, batch ? index : 0, link.url))
      throw invalidDraftInput(
        locale,
        "This URL conflicts with a pending GitHub submission. Check the original issue first.",
        "Ce lien ne correspond pas à la publication GitHub en attente. Vérifiez le ticket d’origine.",
      );
  };
  checkReference(action.spaceId);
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
    // Another draft may have received this GitHub URL during the lookup.
    checkReference(current.spaceId);
    if (
      store.actions
        .listActions({ spaceId: current.spaceId })
        .some(
          (other) =>
            isIssueDraftAction(other) &&
            (other.resolution?.note?.toLowerCase() === link.url.toLowerCase() ||
              recordedIssueLinks(other).some(
                (i) => i.url.toLowerCase() === link.url.toLowerCase(),
              )),
        )
    )
      throw invalidDraftInput(
        locale,
        "This URL already belongs to a different draft.",
        "Ce lien est déjà associé à un autre brouillon.",
      );
    const previous = recordedIssueLinks(current);
    if (batch && previous.some((r) => r.index === index))
      throw invalidDraftInput(locale, "Already recorded.", "Déjà enregistré.");
    const extra: Action["evidence"] = batch
      ? [
          {
            kind: "checks",
            title: locale === "fr" ? "Lien confirmé par vous" : "User-confirmed link",
            rows: [
              {
                name: String(index + 1),
                status: verification.status === "verified" ? "ok" : "warn",
                url: link.url,
                detail: rationale,
                source: "issue_manual:" + String(index),
              },
            ],
            provenance: { source: "orchestrator", readAt: nowIso() },
          },
        ]
      : [];
    if (batch && previous.length + 1 < drafts.length) {
      const partial = store.actions.updateAction(
        actor,
        { ...current, evidence: [...current.evidence, ...extra] },
        "action.updated",
      );
      remember(partial);
      return { saved: partial, pending: null };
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
          locale,
        },
        evidence: [...current.evidence, ...extra, receiptBlock],
        resolvedAt: nowIso(),
      },
      "action.resolved",
    );
    const wakeReason =
      verification.status === "verified"
        ? `Action [${updated.id}] resolved by user. User supplied a GitHub URL. Anonymous GET confirmed issue existence only, not draft content or authorship for ${repository.canonical}: ${link.url} (state: ${verification.state}). Read echo_read_action for issuePublication details. Do not prepare or submit a duplicate issue.`
        : `Action [${updated.id}] resolved by user. User confirmed public GitHub issue URL for ${repository.canonical}: ${link.url}, but independent anonymous GET verification was unavailable (${verification.reason}). Treat the URL as user-confirmed only (not independently verified) and do not submit a duplicate issue without checking.`;
    const pendingWake = {
      spaceId: current.spaceId as SpaceId,
      reason: wakeReason,
      receipt: store.queueWake(current.spaceId, wakeReason, []),
    };
    remember(updated);
    return { saved: updated, pending: pendingWake };
  });

  if (pending) {
    wakeDispatcher.enqueueWake(pending);
    metrics.wakesEnqueued++;
  }
  return saved;
}
