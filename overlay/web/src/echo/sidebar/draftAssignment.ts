import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import type { SpaceId } from "@echo/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { selectThreadAssignment } from "@echo/client-runtime/state/spaces";
import type { EchoClientState } from "@echo/client-runtime/sync";
import { indexSpaces, type SidebarDraftRef } from "./scope";
import { projectKey } from "./workspaces";

export interface DraftIntent extends SidebarDraftRef {
  readonly origin: SpaceId | null;
  readonly spaceId: SpaceId | null;
  readonly explicit: boolean;
  readonly master: string;
}

export function initialDraftOwner(
  candidates: ReadonlySet<SpaceId> | undefined,
  origin: SpaceId | null,
  outsideOnly: boolean,
): SpaceId | null {
  if (!candidates || outsideOnly) return null;
  if (origin !== null) return candidates.has(origin) ? origin : null;
  return candidates.size === 1 ? (candidates.values().next().value ?? null) : null;
}

type CandidateIndex = ReadonlyMap<string, ReadonlySet<SpaceId>>;
export function captureDraft(
  previous: DraftIntent | undefined,
  draft: SidebarDraftRef,
  master: string,
  origin: SpaceId | null,
  outsideOnly: boolean,
  projects: CandidateIndex,
): DraftIntent {
  if (
    previous &&
    previous.environmentId === draft.environmentId &&
    previous.projectId === draft.projectId &&
    previous.threadId === draft.threadId
  )
    return previous;
  const candidates = projects.get(projectKey(draft.environmentId, draft.projectId));
  const workspace = previous ? previous.origin : origin;
  const explicit = previous?.explicit ?? (workspace === null && outsideOnly);
  const spaceId = explicit
    ? previous?.spaceId && candidates?.has(previous.spaceId)
      ? previous.spaceId
      : null
    : initialDraftOwner(candidates, workspace, false);
  return { ...draft, master, origin: workspace, spaceId, explicit };
}

export const draftKey = (master: string, draftId: string) => JSON.stringify([master, draftId]);
export const intentKey = (master: string, environmentId: string, threadId: string) =>
  JSON.stringify([master, environmentId, threadId]);

export interface Intents {
  readonly drafts: Record<string, DraftIntent>;
  readonly pending: Record<string, DraftIntent>;
}
export const useDraftIntents = create<Intents>()(
  persist(() => ({ drafts: {}, pending: {} }), {
    name: "echo.draft-intents.v1",
    storage: createJSONStorage(() => localStorage),
  }),
);

export function intentFor(
  drafts: Intents["drafts"],
  master: string | null,
  draft: Pick<SidebarDraftRef, "environmentId" | "threadId"> | null | undefined,
) {
  if (!master || !draft) return undefined;
  return Object.values(drafts).find(
    (entry) =>
      entry.master === master &&
      entry.environmentId === draft.environmentId &&
      entry.threadId === draft.threadId,
  );
}

// Native empty draft reuse is valid only within the originating workspace.
export function canReuseDraft(draftId: string) {
  const active = useSidebarScopeStore.getState().activeSpaceId;
  return !Object.values(useDraftIntents.getState().drafts).some(
    (entry) => entry.draftId === draftId && entry.origin !== active,
  );
}

export function assignDraft(entry: DraftIntent, spaceId: SpaceId | null) {
  if (!entry.draftId) return;
  const key = draftKey(entry.master, entry.draftId);
  useDraftIntents.setState(({ drafts }) =>
    drafts[key] === entry
      ? { drafts: { ...drafts, [key]: { ...entry, spaceId, explicit: true } } }
      : {},
  );
}

type NativeDrafts = {
  readonly draftThreadsByThreadKey: Readonly<Record<string, SidebarDraftRef>>;
  readonly promotedDraftRedirects: Readonly<
    Record<string, Pick<SidebarDraftRef, "environmentId" | "threadId">>
  >;
};

/** Compare draft identities, never text or local paths. A failed promotion retains the draft
 * and its choice until T3 confirms the final target and removes the draft atomically. */
export function reconcileDrafts(
  store: Intents,
  native: NativeDrafts,
  state: Pick<EchoClientState, "threadAssignments" | "members" | "spaces">,
  master: string,
  origin: SpaceId | null,
  outsideOnly: boolean,
): Intents {
  const drafts = { ...store.drafts };
  const pending = { ...store.pending };
  let changed = false;
  const projects = indexSpaces(state);
  const foreign = new Set(
    Object.values(drafts)
      .filter((entry) => entry.master !== master)
      .map((entry) => entry.draftId),
  );
  for (const [draftId, session] of Object.entries(native.draftThreadsByThreadKey)) {
    if (foreign.has(draftId)) continue;
    const key = draftKey(master, draftId);
    const entry = captureDraft(
      drafts[key],
      {
        draftId,
        environmentId: session.environmentId,
        projectId: session.projectId,
        threadId: session.threadId,
      },
      master,
      origin,
      outsideOnly,
      projects,
    );
    if (entry !== drafts[key]) {
      drafts[key] = entry;
      changed = true;
    }
  }
  for (const [key, entry] of Object.entries(drafts)) {
    if (entry.master !== master || !entry.draftId || native.draftThreadsByThreadKey[entry.draftId])
      continue;
    const redirect = native.promotedDraftRedirects[entry.draftId];
    const assigned = selectThreadAssignment(state, entry.environmentId, entry.threadId);
    // After a restart a confirmed native conversation may outlive its in-memory redirect.
    const target = redirect ?? (assigned?.source === "discovery" ? entry : null);
    if (target) {
      pending[intentKey(master, target.environmentId, target.threadId)] = {
        ...entry,
        environmentId: target.environmentId,
        threadId: target.threadId,
      };
    }
    delete drafts[key];
    changed = true;
  }
  // An explicit move may have arrived while a bind was waiting for a machine to reconnect.
  for (const [key, entry] of Object.entries(pending)) {
    if (entry.master !== master) continue;
    const current = selectThreadAssignment(state, entry.environmentId, entry.threadId);
    if (current && current.source !== "discovery") {
      delete pending[key];
      changed = true;
    }
  }
  return changed ? { drafts, pending } : store;
}
