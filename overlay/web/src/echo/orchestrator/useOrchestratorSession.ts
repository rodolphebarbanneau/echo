import type { EnvironmentId, SpaceId, ThreadId } from "@echo/contracts";
import { useEffect, useLayoutEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import { resolveOrchestratorThreadId } from "../sidebar/scope";
import {
  readComposerDraftPrompt,
  scopeThreadRef,
  useComposerDraftStore,
  useQuietThreadShell,
} from "../t3";
import { appendDraft, ensureSession, sessionKey, useConnectingDrafts } from "./threadSession";

interface Lookup {
  readonly key: string;
  readonly thread?: { readonly threadId: ThreadId; readonly environmentId: EnvironmentId };
  readonly error?: string;
}

export function useOrchestratorSession(
  spaceId: SpaceId | null,
  options: {
    readonly background: boolean;
    readonly overrideThreadId?: ThreadId | null | undefined;
    readonly composing?: boolean;
  },
) {
  const { state, status, activeMasterEnvironmentId: masterId, mutate } = useEcho();
  const key = sessionKey(masterId, spaceId);
  const space = spaceId === null ? null : (state.spaces.get(spaceId) ?? null);
  const spaceReady = spaceId === null || space?.status === "active";
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const result = lookup?.key === key ? lookup : null;
  const syncedId = options.overrideThreadId ?? resolveOrchestratorThreadId(state, spaceId);
  const effectiveThreadId = syncedId ?? result?.thread?.threadId ?? null;
  const effectiveEnvironmentId = syncedId ? masterId : (result?.thread?.environmentId ?? masterId);
  const liveThreadRef =
    effectiveEnvironmentId && effectiveThreadId
      ? scopeThreadRef(effectiveEnvironmentId, effectiveThreadId)
      : null;
  const threadShell = useQuietThreadShell(liveThreadRef);
  const ensureError =
    !spaceReady && status === "connected"
      ? "This space is archived or no longer available."
      : liveThreadRef
        ? null
        : (result?.error ?? null);

  useEffect(() => {
    if (
      options.background ||
      options.overrideThreadId ||
      !spaceReady ||
      status !== "connected" ||
      liveThreadRef ||
      ensureError
    )
      return;
    let active = true;
    void ensureSession(mutate, key, spaceId).then(
      (thread) => {
        if (active) setLookup({ key, thread });
      },
      (error: unknown) => {
        if (active)
          setLookup({ key, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [
    options.background,
    options.overrideThreadId,
    spaceReady,
    status,
    liveThreadRef,
    ensureError,
    mutate,
    spaceId,
    key,
  ]);

  const pending = useConnectingDrafts((s) => s.pending.get(key));
  const ready = Boolean(spaceReady && liveThreadRef && threadShell);
  useLayoutEffect(() => {
    if (
      !pending ||
      !ready ||
      !liveThreadRef ||
      options.background ||
      options.overrideThreadId ||
      options.composing
    )
      return;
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
  }, [
    key,
    liveThreadRef,
    pending,
    ready,
    options.overrideThreadId,
    options.background,
    options.composing,
  ]);

  return {
    key,
    space,
    spaceReady,
    liveThreadRef,
    effectiveEnvironmentId,
    effectiveThreadId,
    threadShell,
    ensureError,
    retry: () => setLookup(null),
    pending,
  };
}
