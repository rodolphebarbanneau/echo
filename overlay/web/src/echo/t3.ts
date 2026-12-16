/**
 * Sole adapter module importing upstream T3 Code web UI primitives, components, and state hooks.
 * Every other file under `overlay/web/src/echo/` imports from `./t3` or `../t3` — NEVER directly from `~/components/*` or `~/state/*`.
 */
import { createElement, lazy, useEffect, useState, type ReactNode } from "react";
import { useAtomValue } from "@effect/atom-react";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import type { LucideIcon } from "lucide-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
export { getTriggerDisplayModelName } from "~/components/chat/providerIconUtils";
import { preloadChunk, trackRequiredChunkLoad } from "~/lib/chunkReloadGuard";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadEnvironment, threadFamilies } from "~/state/threads";
import { SidebarInset, SidebarProvider, useSidebarMobile } from "~/components/ui/sidebar";
import { createLazyBoundary } from "./lazyBoundary";

export function getLazyBoundaryOptions() {
  return { preload: preloadChunk, trackRequired: trackRequiredChunkLoad } as const;
}
const lazyBoundaryOptions = getLazyBoundaryOptions();

export { appAtomRegistry };
export { desktopLocalBackendId } from "~/connection/desktopLocal";
export { threadEnvironment };
export { scopeProjectRef, scopeThreadRef, scopedThreadKey };
export { SidebarInset, SidebarProvider, useSidebarMobile };

/** Observe an already requested family without starting a full transcript read. */
export function useThreadFamilyRead({ environmentId, threadId }: ScopedThreadRef) {
  const status = threadFamilyRead(useAtomValue(threadFamilies.familyAtom(environmentId, threadId)));
  return {
    status,
    retry: () => threadFamilies.refresh(appAtomRegistry, environmentId, threadId),
  };
}

/**
 * Keeps an open settled thread's family mounted in shell rows until the route leaves it.
 * Kept in sync with ThreadRouteView by tests/repository/inputs.test.ts so boot can omit ChatView.
 */
export function useOpenThreadFamily(threadRef: ScopedThreadRef | null, missing: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // Sticks to the route thread, so the row the family brings in does not release it.
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = missing || mountedKey === key ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the open thread's family in the thread family registry until the route leaves it
  useEffect(() => {
    const ref = mountedKey === null ? null : parseScopedThreadKey(mountedKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [mountedKey]);
}

// Lazy boundaries for heavy non-boot upstream UI surfaces so Rolldown keeps ChatView,
// Tiptap/ProseMirror, StyledDiffCodeView, DayPicker/date-fns, and Settings views out of `main.tsx`.

export const ChatView = createLazyBoundary(
  () => import("~/components/ChatView"),
  lazyBoundaryOptions,
);
export const preloadChatView = ChatView.preload;

export const ThreadRouteView = createLazyBoundary(
  () =>
    import("~/components/ThreadRouteView").then((module) => ({
      default: module.ThreadRouteView,
    })),
  {
    ...lazyBoundaryOptions,
    // Matches ThreadRouteView's own shell container before thread data settles (zero flash/spinner).
    renderFallback: (props) =>
      createElement(SidebarInset, {
        className: "h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh",
        inert: props.background ?? false,
      }),
  },
);
export const preloadThreadRouteView = ThreadRouteView.preload;

export const ChatMarkdown = createLazyBoundary(() => import("~/components/ChatMarkdown"), {
  ...lazyBoundaryOptions,
  // Keep an answer readable while the formatter loads, including on cold Orbit visits.
  renderFallback: ({ text }) =>
    createElement("div", { className: "whitespace-pre-wrap wrap-anywhere" }, text),
});
export const preloadChatMarkdown = ChatMarkdown.preload;

export const StyledDiffCodeView = createLazyBoundary(
  () =>
    import("~/components/diffs/StyledDiffCodeView").then((module) => ({
      default: module.StyledDiffCodeView,
    })),
  {
    ...lazyBoundaryOptions,
    renderFallback: (props) =>
      createElement("div", {
        ...(props.className !== undefined ? { className: props.className } : {}),
        ...(props.style !== undefined ? { style: props.style } : {}),
      }),
  },
);

// The popover must measure the calendar itself on its first commit.
// Its Suspense boundary belongs outside the popup, leaving the trigger mounted.
const loadCalendar = () =>
  import("~/components/ui/calendar").then(({ Calendar }) => ({ default: Calendar }));
export const Calendar = lazy(() => trackRequiredChunkLoad(loadCalendar));
export const preloadCalendar = () => preloadChunk(loadCalendar);

export const QRCodeSvg = createLazyBoundary(
  () =>
    import("~/components/ui/qr-code").then((module) => ({
      default: module.QRCodeSvg,
    })),
  lazyBoundaryOptions,
);

export const ThreadSubagentsPanel = createLazyBoundary(
  () =>
    import("~/components/chat/ThreadSubagentsPanel").then((module) => ({
      default: module.ThreadSubagentsPanel,
    })),
  lazyBoundaryOptions,
);

export const LinkedThread = createLazyBoundary(
  () =>
    import("~/components/chat/LinkedThreadPane").then((module) => ({
      default: module.LinkedThread,
    })),
  lazyBoundaryOptions,
);

export const ThreadLinkPrompt = createLazyBoundary(
  () =>
    import("~/components/promptLinks/ThreadLinkPrompt").then((module) => ({
      default: module.ThreadLinkPrompt,
    })),
  lazyBoundaryOptions,
);

export const ProviderModelPicker = createLazyBoundary(
  () =>
    import("~/components/chat/ProviderModelPicker").then((module) => ({
      default: module.ProviderModelPicker,
    })),
  lazyBoundaryOptions,
);

export const TraitsPicker = createLazyBoundary(
  () =>
    import("~/components/chat/TraitsPicker").then((module) => ({
      default: module.TraitsPicker,
    })),
  lazyBoundaryOptions,
);

export const PanelLayoutControls = createLazyBoundary(
  () =>
    import("~/components/chat/PanelLayoutControls").then((module) => ({
      default: module.PanelLayoutControls,
    })),
  lazyBoundaryOptions,
);
export type { PanelLayoutControlsProps } from "~/components/chat/PanelLayoutControls";

export const ThreadDetailsCard = createLazyBoundary(
  () =>
    import("~/components/chat/ThreadDetailsCard").then((module) => ({
      default: module.ThreadDetailsCard,
    })),
  lazyBoundaryOptions,
);

export const OrderedDetailsBlocks = createLazyBoundary(
  () =>
    import("~/components/chat/ThreadDetailsBlocks").then((module) => ({
      default: module.OrderedDetailsBlocks,
    })),
  lazyBoundaryOptions,
);

export const ThreadDetailsTasks = createLazyBoundary(
  () =>
    import("~/components/chat/ThreadDetailsTasks").then((module) => ({
      default: module.ThreadDetailsTasks,
    })),
  lazyBoundaryOptions,
);

export const ThreadDetailsUsage = createLazyBoundary(
  () =>
    import("~/components/chat/ThreadDetailsUsage").then((module) => ({
      default: module.ThreadDetailsUsage,
    })),
  lazyBoundaryOptions,
);

export const ThreadDetailsContext = createLazyBoundary(
  () =>
    import("~/components/chat/ThreadDetailsUsage").then((module) => ({
      default: module.ThreadDetailsContext,
    })),
  lazyBoundaryOptions,
);

export const AddEnvironmentDialog = createLazyBoundary(
  () =>
    import("~/components/settings/AddEnvironmentDialog").then((module) => ({
      default: module.AddEnvironmentDialog,
    })),
  lazyBoundaryOptions,
);

export const EnvironmentRow = createLazyBoundary(
  () =>
    import("~/components/settings/EnvironmentRow").then((module) => ({
      default: module.EnvironmentRow,
    })),
  lazyBoundaryOptions,
);

export const EnvironmentTransportLabel = createLazyBoundary(
  () =>
    import("~/components/settings/EnvironmentRow").then((module) => ({
      default: module.EnvironmentTransportLabel,
    })),
  lazyBoundaryOptions,
);

// Use the same on-demand catalogue as the native picker and project favicons.
// The caller supplies its usual missing-icon fallback while the catalogue loads.
interface LucideLookupProps {
  readonly name: string;
  readonly fallback?: ReactNode;
  readonly children: (glyph: LucideIcon | undefined) => ReactNode;
}

export const LucideLookup = createLazyBoundary(
  () =>
    import("~/lib/lucideIconByName").then(({ lucideIconByName }) => ({
      default: ({ name, children }: LucideLookupProps) => children(lucideIconByName(name)),
    })),
  {
    ...lazyBoundaryOptions,
    renderFallback: ({ fallback }) => fallback,
  },
);

export const ProjectIconPickerDialog = createLazyBoundary(
  () =>
    import("~/components/settings/ProjectIconPickerDialog").then((module) => ({
      default: module.ProjectIconPickerDialog,
    })),
  lazyBoundaryOptions,
);

// Synchronous upstream primitives, hooks, stores, and lightweight helpers.

// Mounted for every /_chat route to retain dictation while the composer is off screen.
export { GlobalVoiceInputIndicator } from "~/components/chat/GlobalVoiceInputIndicator";
export { cn, newThreadId, normalizeSearchText, randomUUID } from "~/lib/utils";
export { welcomeAgentState } from "~/onboarding/welcomePage.logic";
export { workspaceAreaProps } from "~/lib/workspaceFocus";
export { useOwnerWindow } from "~/lib/ownerWindow";
export { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
export { THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS } from "~/components/chat/threadDetailsPanelStyles";
export { ThreadDetailsSection } from "~/components/chat/ThreadDetailsSection";
export { findLatestTaskList } from "~/session-logic";
export { primaryServerKeybindingsAtom } from "~/state/server";
export { useQuietThreadVisibleTurnItems, useThreadRelationshipShells } from "~/state/entities";
export { resolveShortcutCommand } from "~/keybindings";
export { isElectron } from "~/env";
export { isLocalEnvironmentDisabled } from "~/localEnvironment";
export { APP_DISPLAY_NAME, ECHO_TRADEMARK_NOTICE } from "~/branding";
export { navigateHistory, useCanNavigateHistory } from "~/navigationHistory";
export { useNowMinute } from "~/hooks/useNowMinute";
export { useDelayedStatus } from "~/hooks/useDelayedStatus";
export { useThreadActions } from "~/hooks/useThreadActions";
export { getClientSettings, useClientSettings, updateClientSettings } from "~/hooks/useSettings";
export { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";
export {
  composerDraftHasUserContent,
  useComposerDraftStore,
  useThreadHasUnsentDraft,
  type DraftId,
} from "~/composerDraftStore";
export { openCommandPalette } from "~/commandPaletteBus";
export {
  dispatchCommandPalette,
  isCommandPaletteMounted,
  useCommandPaletteStore,
} from "~/commandPaletteStore";
export { ComposerHandleContext } from "~/composerHandleContext";
export { BackgroundThreadContext, HiddenThreadContext } from "~/components/chat/backgroundThread";
export { retainThreadFindForRoute } from "~/components/chat/threadFindStore";
export { RelativeTime } from "~/components/RelativeTime";
export { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
export {
  resolveSideThreadOpenTarget,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
export { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
export { useEnvironmentScope, useEnvironmentsWithScope } from "~/state/session";
export { useEnvironment } from "~/state/environments";
export { linkedThreadSurface, linkedThreadRouteParams } from "~/linkedThreadSurface";
export { useDiffPanelStore } from "~/diffPanelStore";
export {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "~/components/sidebar/mainAppLocation";
export { resolveThreadRouteTarget } from "~/threadRoutes";
export { ComposerBanner } from "~/components/chat/ComposerBanner";
export { ComposerControl } from "~/components/chat/ComposerControl";
export { ComposerSurface, composerMainSurfaceClassName } from "~/components/chat/ComposerSurface";
export { forwardWheelToTimeline } from "~/components/chat/timelineMinimapWheel";
export { isTimelineScrollTarget } from "~/components/chat/timelineScrollTarget";
export {
  createPageScrollController,
  getTimelinePageScrollKey,
} from "~/components/chat/pageScrollController";
export {
  resolveRuntimeModeOptions,
  runtimeModeConfig,
  runtimeModeOptions,
} from "~/components/chat/runtimeModeConfig";
export { AppRouteModalClose } from "~/components/AppRouteModal";
export { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
export { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
export { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
export { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
export { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
export { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
export { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "~/rightPanelLayout";
export { observeResize } from "~/lib/observeResize";
export { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
export {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "~/components/WorkspaceBreadcrumb";
export { SidebarPointerSensor } from "~/components/Sidebar.pointer";
export {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictCarriedRowsToScrollContent,
} from "~/components/Sidebar.drag";
export { createSidebarListMotion } from "~/components/Sidebar.motion";
export {
  animateSidebarLayoutChanges,
  resolveSidebarDropTarget,
  resolveThreadLastVisitedAt,
} from "~/components/Sidebar.logic";
export {
  PendingSyncLabel,
  TopStatusIcon,
  WorkingDuration,
} from "~/components/sidebar/SidebarThreadRow";
export { useUiStateStore } from "~/uiStateStore";
export {
  SIDEBAR_GROUP_DRAG_OFFSET,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SIDEBAR_SORTABLE_DRAG_ENABLED,
} from "~/components/sidebar/SidebarThreadRow";
export { buildGroupMenuItems } from "~/components/threadActionMenu.logic";
export { SidebarChromeFooter } from "~/components/sidebar/SidebarChrome";
export type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
export { shortcutLabelForCommand } from "~/keybindings";
export { textDirection } from "~/textDirection";
export { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
export { ProjectScopeRowIcon as ScopeRowIcon } from "~/components/sidebar/SidebarProjectScopeMenu";
export { ProjectRowActions } from "~/components/ProjectComboboxRow";
export { ProjectPinButton, isProjectPinShortcut } from "~/components/ProjectPinButton";
export {
  useVirtualizedCombobox,
  VirtualizedComboboxList,
} from "~/components/VirtualizedComboboxList";
export { SidebarHeaderIconButton } from "~/components/sidebar/SidebarThreadHeader";
export { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
export { ITEM_ROW_CLASSNAME } from "~/components/settings/itemRows";
export type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
export { SettingsGroup } from "~/components/settings/SettingsGroup";
export { ScopeMenu as SettingsScopeMenu } from "~/components/settings/SettingsScopeSentence";
export { PageEmptyState } from "~/components/PageEmptyState";
export { useSearchableSetting } from "~/components/settings/settingsSearch";
export { commitNumberFieldOnEnter } from "~/components/settings/commitNumberFieldOnEnter";
export {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
export { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
export {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
export { Badge } from "~/components/ui/badge";
export { Button, InlineButton } from "~/components/ui/button";
export { Checkbox } from "~/components/ui/checkbox";
export {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxListVirtualized,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
  useComboboxFilter,
} from "~/components/ui/combobox";
export { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
export { CollapsibleSectionHeader } from "~/components/ui/collapsible-section-header";
export {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
export {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
export { Input } from "~/components/ui/input";
export { Kbd } from "~/components/ui/kbd";
export { Label } from "~/components/ui/label";
export {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSearchInput,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
export {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "~/components/ui/number-field";
export {
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
export { ScrollArea } from "~/components/ui/scroll-area";
export { useMediaQuery } from "~/hooks/useMediaQuery";
export {
  Select,
  SelectButton,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
export { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
export {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
export { Skeleton } from "~/components/ui/skeleton";
export { Spinner } from "~/components/ui/spinner";
export { Switch } from "~/components/ui/switch";
export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
export { Textarea } from "~/components/ui/textarea";
export { toastManager, stackedThreadToast } from "~/components/ui/toast";
export {
  canCheckForUpdate,
  getDesktopUpdateActionError,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateInstallConfirmationMessage,
  installDesktopUpdate,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
} from "~/components/desktopUpdate.logic";
export { downloadLocalUpdate } from "~/components/sidebar/SidebarUpdatePill";
export { useDesktopUpdateState } from "~/state/desktopUpdate";
export { ensureLocalApi } from "~/localApi";
export { thrownErrorMessage } from "@t3tools/client-runtime/errors";
export { m as resolveT3Message } from "~/i18n/messages";
export { useFormattingLocale } from "~/i18n/I18nProvider";
export { formatShortTimestamp, weekStartsOn } from "~/timestampFormat";
export { Toggle, ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
export {
  Tooltip,
  TooltipPopup,
  TooltipScrollDismissArea,
  TooltipTrigger,
} from "~/components/ui/tooltip";
export {
  useProjects as useT3Projects,
  useQuietThreadShell,
  useQuietThreadShells,
  useQuietThreadProjection,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useServerConfigs as useT3ServerConfigs,
  useThreadHistory,
  useThreadError,
  useThreadShells as useT3ThreadShells,
  useVisibleThreadShells,
  useThreadStatus,
  useThreadVisibleTurnItems,
  readThreadShell,
} from "~/state/entities";
export { presentThreadShellFromProjection } from "~/components/ChatView.logic";
export {
  pickSnoozePreset as pickT3SnoozePreset,
  resolveSnoozePresets as resolveT3SnoozePresets,
  type SnoozePreset as T3SnoozePreset,
} from "~/components/Sidebar.snooze";
export { requestCustomSnooze } from "~/components/customSnoozeDialogStore";
export {
  type EnvironmentPresentation,
  readEnvironment,
  readPrimaryEnvironmentId,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
export {
  readPreparedConnection,
  useEnvironmentScopeDenied,
  usePreparedConnection,
} from "~/state/session";
export { connectionAtomRuntime } from "~/connection/runtime";
export { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
export { isScratchProject } from "@t3tools/client-runtime/state/projects";
export { ManagedRelay } from "@t3tools/client-runtime/relay";
export type { PreparedConnection } from "@t3tools/client-runtime/connection";
export { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
export { useAtomValue };
export { environmentPresentations } from "~/state/presentation";
export { useUsage } from "~/state/usage";
export { readUsagePagePreferences } from "~/components/usage/usagePagePreferences";
export { PROVIDER_PRESENTATION } from "~/components/usage/usageProviders";
export { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
export { providerClients } from "~/components/settings/providerDriverMeta";
export { useAtomCommand } from "~/state/use-atom-command";
export { requestConfirmDialog } from "~/confirmDialog";
export { providerInstanceEntriesFor } from "~/providerInstances";
export { getCustomModelOptionsByInstance } from "~/modelSelection";
export { CommandId, resolveEnvironmentMachineKind } from "@t3tools/contracts";
export { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
export { useRightPanelStore } from "~/rightPanelStore";
export { useEnvironmentSupportsServerBrowser } from "~/state/entities";
export { previewEnvironment } from "~/state/preview";
export const ServerBrowserSurface = createLazyBoundary(
  () =>
    import("~/browser/ServerBrowserSurface").then(({ ServerBrowserSurface }) => ({
      default: ServerBrowserSurface,
    })),
  lazyBoundaryOptions,
);
export { dockFloatingPreviewInPanel } from "~/components/preview/agentOpenedPreviews";
export { usePreviewSession } from "~/components/preview/usePreviewSession";
export {
  readThreadPreviewState,
  setActivePreviewTab,
  useThreadPreviewState,
  type ThreadPreviewState,
} from "~/previewStateStore";
export { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
export { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
export { useGT, useMessages } from "gt-react";
export type {
  CommandPaletteActionItem,
  CommandPaletteGroup,
  CommandPaletteOpenIntent,
  CommandPaletteSubmenuItem,
  CommandPaletteView,
} from "~/components/CommandPalette.logic";
export { readComposerDraftPrompt } from "~/composerDraftStore";
export type { SidebarListItem, SidebarSection } from "~/components/Sidebar.logic";
export { projectIconColorClassName } from "~/projectIconColors";
export { contextMenuSourceOf } from "~/contextMenuSource";
export { T } from "gt-react";
export { ProjectMonogram as NativeMonogram } from "~/components/ProjectMonogram";
export {
  SpeechTextField,
  TextFieldDictationCover,
  TextFieldSpeechControls,
  type TextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
export { filterSearchableThreads } from "@t3tools/client-runtime/state/thread-search";
export { useThreadSearch } from "~/state/queries";

// Machine setup uses the same address ordering and one-time credential issuer as native settings.
export { linkableMachines } from "@t3tools/client-runtime/link-request";
export { authEnvironment } from "~/state/auth";
export {
  readEnvironmentScope,
  readEnvironmentScopeDenied,
  useEnvironmentSessionState,
} from "~/state/session";
export { resolveDesktopPairingUrl } from "~/components/settings/pairingUrls";
export { parsePairingUrlFields } from "~/components/settings/ConnectionsSettings.logic";
