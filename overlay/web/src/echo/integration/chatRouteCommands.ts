import type { KeybindingCommand, ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import { currentThreadProject } from "../sidebar/threadDestinations";
import type { SidebarT3Project } from "../sidebar/scope";
import { threadRouteState } from "../sidebar/threadRouteState";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import { type DraftId, useComposerDraftStore } from "../t3";

export type RouteCommandHandler = (event: KeyboardEvent) => boolean | void;

export type EchoThreadRouteTarget =
  | { readonly kind: "server"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "draft"; readonly draftId: DraftId };

export interface EchoNewThreadCommandDeps {
  readonly readRouteTarget: () => EchoThreadRouteTarget | null;
  readonly readProjects: () => ReadonlyArray<SidebarT3Project>;
  readonly readThreadShell: (
    ref: ScopedThreadRef,
  ) => Pick<ScopedProjectRef, "environmentId" | "projectId"> | null;
  readonly handleNewThread: (projectRef: ScopedProjectRef) => Promise<unknown>;
  readonly openCommandPalette: (intent: { readonly open: "new-thread-in" }) => void;
  readonly claim: (event: KeyboardEvent) => void;
}

/**
 * Composes native chat route shortcuts with Echo destination semantics:
 * `chat.new` always opens the destination picker, while `chat.newLocal`
 * targets only a real current thread/draft project and otherwise opens the picker.
 */
export function withEchoNewThreadCommands<
  T extends Partial<Record<KeybindingCommand, RouteCommandHandler>>,
>(
  commands: T,
  deps: EchoNewThreadCommandDeps,
): Omit<T, "chat.new" | "chat.newLocal"> & {
  readonly "chat.new": RouteCommandHandler;
  readonly "chat.newLocal": RouteCommandHandler;
} {
  return {
    ...commands,
    "chat.new": (event: KeyboardEvent) => {
      deps.claim(event);
      deps.openCommandPalette({ open: "new-thread-in" });
    },
    "chat.newLocal": (event: KeyboardEvent) => {
      deps.claim(event);
      const target = deps.readRouteTarget();
      const drafts = useComposerDraftStore.getState();
      const activeThread =
        target?.kind === "server" ? deps.readThreadShell(target.threadRef) : null;
      const activeDraftThread = target
        ? target.kind === "server"
          ? drafts.getDraftThread(target.threadRef)
          : drafts.getDraftSession(target.draftId)
        : null;
      const current = currentThreadProject(
        { activeThread: activeThread ?? undefined, activeDraftThread },
        deps.readProjects(),
      );
      if (current) void deps.handleNewThread(current);
      else deps.openCommandPalette({ open: "new-thread-in" });
    },
  };
}

export function activeThreadRouteState() {
  return threadRouteState(useSidebarScopeStore.getState().activeSpaceId);
}
