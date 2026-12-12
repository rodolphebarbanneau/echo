import { useOrderedActions } from "../sidebar/useSidebarOutline";
import { selectActionQueue, type ActionOrigin } from "../actions/actionOrigin";
import { useActionOrigin, useNavigateAction, useOpenAction } from "../actions/useActionOrigin";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { useEcho } from "../EchoProvider";
import { ECHO_SPEC_SHORTCUT_ITEMS, dispatchEchoKey, shouldIgnoreEchoKey } from "../echoKeys";
import { orbitPathForDashboardPath, resolveEchoRouteTarget } from "../routes/echoRoutes";
import { extractActionIdFromPath } from "../sidebar/scope";
import {
  isFullStageOrchestratorRoute,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Kbd,
} from "../t3";

interface ShortcutsDialogState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly toggle: () => void;
}

export const useEchoShortcutsDialogStore = create<ShortcutsDialogState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
}));

export function openEchoShortcutsDialog(): void {
  useEchoShortcutsDialogStore.getState().setOpen(true);
}

/**
 * Global keyboard shortcuts + connection route recovery + ShortcutsDialog
 * mounted once inside the router shell (via OrchestratorPanel in AppSidebarLayout).
 *
 * Handles `C`, `B`, `J`, `K`, `/`, `?` across ALL `/echo/*` routes per Spec 5.5,
 * and auto-retries the Echo Master connection when transitioning from `/pair` to `/echo`.
 */
export function EchoGlobalShortcuts() {
  const { state, retryConnection, activeMasterEnvironmentId } = useEcho();
  const location = useLocation();
  const navigate = useNavigate();
  const openAction = useOpenAction();
  const goTo = useNavigateAction();
  const origin = useActionOrigin();
  const requestFocusComposer = useOrchestratorPanelStore((s) => s.requestFocusComposer);
  const shortcutsOpen = useEchoShortcutsDialogStore((s) => s.open);
  const setShortcutsOpen = useEchoShortcutsDialogStore((s) => s.setOpen);
  const toggleShortcutsOpen = useEchoShortcutsDialogStore((s) => s.toggle);

  // Auto-retry connection only when transitioning out of `/pair` (never on normal offline route changes)
  const prevPathRef = useRef<string>(location.pathname);
  useEffect(() => {
    const prev = prevPathRef.current;
    prevPathRef.current = location.pathname;
    const cameFromPair = prev === "/pair" || prev.startsWith("/pair/");
    const stillOnPair = location.pathname === "/pair" || location.pathname.startsWith("/pair/");
    if (cameFromPair && !stillOnPair) {
      void retryConnection();
    }
  }, [location.pathname, retryConnection]);

  const activeSpaceId = useEffectiveSpaceId();
  const route = resolveEchoRouteTarget(location.pathname);
  const scope: ActionOrigin = {
    masterId: activeMasterEnvironmentId,
    spaceId: activeSpaceId,
    presentation: "standard",
    returnTo: null,
    collection:
      route?.kind === "goal" ? { kind: "goal", goalId: route.goalId } : { kind: "workspace" },
  };
  const openActions = useOrderedActions(selectActionQueue(state, scope).actions, scope.spaceId);
  const currentActionId = extractActionIdFromPath(location.pathname);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreEchoKey(event)) return;
      // Allow `?` to close the shortcuts dialog when it is already open
      if (shortcutsOpen && event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setShortcutsOpen(false);
        return;
      }

      const navigateToAdjacentAction = (direction: 1 | -1) => {
        const target = direction === 1 ? openActions[0] : openActions[openActions.length - 1];
        if (target) openAction(target.id, scope);
      };

      // On `/echo/orbit*`, OrbitView owns all Overview shortcuts (`V`, `W`, `F`, `C`, `J/K`, arrows, Esc),
      // so GlobalShortcuts only handles `?` for the keyboard shortcuts help dialog.
      const isOrbitRoute =
        location.pathname === "/echo/orbit" || location.pathname.startsWith("/echo/orbit/");

      const handled = dispatchEchoKey(
        event,
        location.pathname,
        isOrbitRoute
          ? {
              onToggleHelp: () => toggleShortcutsOpen(),
            }
          : {
              onNextAction: currentActionId ? undefined : () => navigateToAdjacentAction(1),
              onPrevAction: currentActionId ? undefined : () => navigateToAdjacentAction(-1),
              onOpenBoard: () => {
                if (activeSpaceId) {
                  void navigate({
                    to: "/echo/spaces/$spaceId",
                    params: { spaceId: activeSpaceId },
                  });
                } else {
                  void navigate({ to: "/echo" });
                }
              },
              onToggleOrbit: () => {
                if (currentActionId && origin) {
                  goTo(currentActionId, { ...origin, presentation: "orbit" });
                  return;
                }
                const dest = orbitPathForDashboardPath(location.pathname);
                void navigate({ href: dest });
              },
              onToggleOrchestrator: () => {
                if (isFullStageOrchestratorRoute(location.pathname)) {
                  if (activeSpaceId) {
                    void navigate({
                      to: "/echo/spaces/$spaceId",
                      params: { spaceId: activeSpaceId },
                    });
                  } else {
                    void navigate({ to: "/echo" });
                  }
                } else if (activeSpaceId) {
                  void navigate({
                    to: "/echo/spaces/$spaceId/orchestrator",
                    params: { spaceId: activeSpaceId },
                  });
                } else {
                  void navigate({ to: "/echo/orchestrator" });
                }
              },
              onFocusOrchestrator: () => {
                const boardEditable = document.querySelector<HTMLElement>(
                  '[data-board-orchestrator-composer] [contenteditable="true"], [data-board-orchestrator-composer] textarea',
                );
                if (boardEditable) {
                  boardEditable.focus();
                  return;
                }
                const boardInput = document.querySelector<HTMLElement>(
                  "[data-board-orchestrator-input]",
                );
                if (boardInput) {
                  boardInput.click();
                  return;
                }
                if (!isFullStageOrchestratorRoute(location.pathname)) {
                  if (activeSpaceId) {
                    void navigate({
                      to: "/echo/spaces/$spaceId/orchestrator",
                      params: { spaceId: activeSpaceId },
                    });
                  } else {
                    void navigate({ to: "/echo/orchestrator" });
                  }
                }
                requestFocusComposer();
              },
              onToggleHelp: () => toggleShortcutsOpen(),
            },
      );

      if (handled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    shortcutsOpen,
    setShortcutsOpen,
    toggleShortcutsOpen,
    location.pathname,
    activeSpaceId,
    openActions,
    currentActionId,
    scope,
    origin,
    openAction,
    goTo,
    navigate,
    requestFocusComposer,
  ]);

  const triageItems = ECHO_SPEC_SHORTCUT_ITEMS.filter((i) => i.group === "Triage");
  const navigateItems = ECHO_SPEC_SHORTCUT_ITEMS.filter((i) => i.group === "Navigate");
  const overviewItems = ECHO_SPEC_SHORTCUT_ITEMS.filter((i) => i.group === "Overview");

  const shortcutGroups = [
    { title: "Action triage", items: triageItems },
    { title: "Navigate", items: navigateItems },
    { title: "Overview", items: overviewItems },
  ] as const;

  return (
    <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Active on Echo views when no text field or dialog is focused.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {shortcutGroups.map((section) => (
            <div key={section.title} className="space-y-1.5">
              <p className="text-2xs font-medium text-muted-foreground">{section.title}</p>
              <div className="divide-y divide-border/60 rounded-lg border border-border/80 bg-card/50">
                {section.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs"
                  >
                    <span className="text-foreground">{item.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {item.keys.map((k) => (
                        <Kbd key={k} variant="outline">
                          {k}
                        </Kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </DialogPanel>

        <DialogFooter>
          <DialogClose
            render={
              <Button type="button" variant="outline">
                Done
              </Button>
            }
          />
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
