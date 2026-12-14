import type { EnvironmentId, SpaceId, ThreadId } from "@echo/contracts";
import { useEffect, useLayoutEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import { resolveOrchestratorThreadId } from "../sidebar/scope";
import {
  environmentPresentations,
  presentThreadShellFromProjection,
  readComposerDraftPrompt,
  scopeThreadRef,
  useAtomValue,
  useComposerDraftStore,
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadError,
  useThreadLastVisitedAt,
  useThreadStatus,
  useThreadUpdatedAt,
} from "../t3";
import {
  appendDraft,
  ensureSession,
  hostProviderReady,
  sessionKey,
  sessionStartError,
  useConnectingDrafts,
} from "./threadSession";

interface Lookup {
  readonly key: string;
  readonly thread?: { readonly threadId: ThreadId; readonly environmentId: EnvironmentId };
  readonly error?: string;
  readonly startedReady?: boolean;
  readonly retry?: boolean;
}

export function useOrchestratorSession(
  spaceId: SpaceId | null,
  options: {
    readonly background: boolean;
    readonly composing?: boolean;
  },
) {
  const { state, status, activeHostEnvironmentId: masterId, mutate, retryConnection } = useEcho();
  const key = sessionKey(masterId, spaceId);
  const space = spaceId === null ? null : (state.spaces.get(spaceId) ?? null);
  const spaceReady = spaceId === null || space?.status === "active";
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const result = lookup?.key === key ? lookup : null;
  const syncedId = resolveOrchestratorThreadId(state, spaceId);
  const effectiveThreadId = syncedId ?? result?.thread?.threadId ?? null;
  const providerReady = useAtomValue(
    environmentPresentations.providersByEnvironmentAtom,
    (providers) => hostProviderReady(providers, effectiveThreadId ? null : masterId),
  );
  const effectiveEnvironmentId = syncedId ? masterId : (result?.thread?.environmentId ?? masterId);
  const liveThreadRef =
    effectiveEnvironmentId && effectiveThreadId
      ? scopeThreadRef(effectiveEnvironmentId, effectiveThreadId)
      : null;
  const indexedShell = useQuietThreadShell(liveThreadRef);
  // An idle Orchestrator can fall outside the settled sidebar window. Use the same
  // direct-link fallback as ChatView without subscribing to extra detail on hidden pages.
  const fallbackRef = !indexedShell && !options.background && spaceReady ? liveThreadRef : null;
  const projection = useQuietThreadProjection(fallbackRef)?.projection;
  const updatedAt = useThreadUpdatedAt(fallbackRef);
  const lastVisitedAt = useThreadLastVisitedAt(fallbackRef);
  const threadError = useThreadError(fallbackRef);
  const threadStatus = useThreadStatus(fallbackRef);
  const threadShell =
    indexedShell ??
    (fallbackRef && projection && updatedAt && threadStatus !== "deleted"
      ? presentThreadShellFromProjection(
          fallbackRef.environmentId,
          fallbackRef.threadId,
          projection,
          { updatedAt, lastVisitedAt },
        )
      : null);
  const detailUnavailable =
    fallbackRef !== null && !threadShell && (threadError !== null || threadStatus === "deleted");
  const ensureError =
    !spaceReady && status === "connected"
      ? "This space is archived or no longer available."
      : detailUnavailable
        ? "The Orchestrator conversation is unavailable. Reconnect to refresh it."
        : liveThreadRef
          ? null
          : sessionStartError(status === "connected" ? providerReady : undefined, result);

  useEffect(() => {
    if (options.background || !spaceReady || status !== "connected" || liveThreadRef || ensureError)
      return;
    let active = true;
    void ensureSession(mutate, key, spaceId).then(
      (thread) => {
        if (active) setLookup({ key, thread });
      },
      (error: unknown) => {
        if (active)
          setLookup({
            key,
            error: error instanceof Error ? error.message : String(error),
            startedReady: providerReady === true,
          });
      },
    );
    return () => {
      active = false;
    };
  }, [
    options.background,
    spaceReady,
    status,
    liveThreadRef,
    ensureError,
    mutate,
    spaceId,
    key,
    providerReady,
  ]);

  const pending = useConnectingDrafts((s) => s.pending.get(key));
  const ready = Boolean(spaceReady && liveThreadRef && threadShell);
  useLayoutEffect(() => {
    if (!pending || !ready || !liveThreadRef || options.background || options.composing) return;
    const queue = useConnectingDrafts.getState();
    if (!queue.take(key, pending.draft)) return;
    try {
      const text = appendDraft(readComposerDraftPrompt(liveThreadRef), pending.draft);
      useComposerDraftStore.getState().setPrompt(liveThreadRef, text);
      queue.finish(key, true);
    } catch (error) {
      queue.finish(key, false);
      throw error;
    }
  }, [key, liveThreadRef, pending, ready, options.background, options.composing]);

  return {
    key,
    space,
    spaceReady,
    liveThreadRef,
    effectiveEnvironmentId,
    effectiveThreadId,
    threadShell,
    ensureError,
    retry: () => {
      if (detailUnavailable) void retryConnection();
      else setLookup({ key, retry: true });
    },
    pending,
  };
}
