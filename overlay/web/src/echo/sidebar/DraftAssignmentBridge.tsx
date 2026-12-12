import { ECHO_RPC_METHODS } from "@echo/contracts";
import { useLayoutEffect, useEffect, useEffectEvent, useState } from "react";
import { useEcho } from "../EchoProvider";
import { toastManager, useComposerDraftStore, useGT } from "../t3";
import { reconcileDrafts, useDraftIntents, type DraftIntent } from "./draftAssignment";
import { sidebarLayout } from "./layout";
import { useEffectiveSpaceId } from "./useEffectiveSpaceId";
import { useSidebarPreferences } from "./useSidebarPreferences";

function BindAssignment({ entry, id }: { readonly entry: DraftIntent; readonly id: string }) {
  const { mutate } = useEcho();
  const gt = useGT();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let stopped = false;
    const toastId = JSON.stringify([id, attempt]);
    let timer: ReturnType<typeof setTimeout>;
    async function bind(failures: number) {
      try {
        await mutate(ECHO_RPC_METHODS.spacesAssignThread, {
          environmentId: entry.environmentId,
          threadId: entry.threadId,
          projectId: entry.projectId,
          spaceId: entry.spaceId,
          mode: "bind",
        });
        if (stopped) return;
        useDraftIntents.setState(({ pending }) => {
          const next = { ...pending };
          if (next[id] === entry) delete next[id];
          return { pending: next };
        });
      } catch (error) {
        if (stopped) return;
        // The native promotion can precede the Master's inventory update.
        if (failures < 4) {
          timer = setTimeout(() => void bind(failures + 1), 300 * 2 ** failures);
          return;
        }
        toastManager.add({
          id: toastId,
          type: "error",
          title: gt`Could not assign thread. It remains available at Root.`,
          description: String(error),
          actionProps: { children: gt`Retry`, onClick: () => retry((value) => value + 1) },
        });
      }
    }
    void bind(0);
    return () => {
      stopped = true;
      clearTimeout(timer);
      toastManager.close(toastId);
    };
  }, [entry, id, attempt, mutate, gt]);
  return null;
}

/** Subscribe at the native draft boundary, including background promotion after navigation.
 * A promotion attempt can roll back. Only a confirmed redirect binds the final thread ID. */
export function DraftAssignmentBridge() {
  const { state, activeMasterEnvironmentId: master } = useEcho();
  const origin = useEffectiveSpaceId();
  const outsideOnly = !sidebarLayout(useSidebarPreferences(), "root").showAll;
  const pending = useDraftIntents((s) => s.pending);
  const draftContext = useEffectEvent(() => ({ origin, outsideOnly }));
  const { hydrated, members, spaces, threadAssignments } = state;
  useLayoutEffect(() => {
    if (!master || !hydrated) return;
    const reconcile = (
      native: ReturnType<typeof useComposerDraftStore.getState>,
      created: boolean,
    ) => {
      const current = useDraftIntents.getState();
      // Restored drafts without an intent must never borrow the currently open Space.
      const context = created ? draftContext() : { origin: null, outsideOnly: false };
      const next = reconcileDrafts(
        current,
        native,
        { members, spaces, threadAssignments },
        master,
        context.origin,
        context.outsideOnly,
      );
      if (next !== current) useDraftIntents.setState(next);
    };
    reconcile(useComposerDraftStore.getState(), false);
    return useComposerDraftStore.subscribe((native, previous) => {
      if (
        native.draftThreadsByThreadKey !== previous.draftThreadsByThreadKey ||
        native.promotedDraftRedirects !== previous.promotedDraftRedirects
      )
        reconcile(native, true);
    });
  }, [hydrated, members, spaces, threadAssignments, master]);
  if (state.status !== "connected" || !state.hydrated) return null;
  return (
    <>
      {Object.entries(pending).map(
        ([id, entry]) =>
          entry.master === master && <BindAssignment key={id} id={id} entry={entry} />,
      )}
    </>
  );
}
