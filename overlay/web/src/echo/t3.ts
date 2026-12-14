/**
 * Sole adapter module importing upstream T3 Code web UI primitives, components, and state hooks (Spec 3.1, G14).
 * Every other file under `overlay/web/src/echo/` imports from `./t3` or `../t3` — NEVER directly from `~/components/*` or `~/state/*`.
 */
import { lazy } from "react";

export { cn, newMessageId, newThreadId, normalizeSearchText, randomUUID } from "~/lib/utils";
export { welcomeAgentState } from "~/onboarding/welcomePage.logic";
export { workspaceAreaProps } from "~/lib/workspaceFocus";
export { useOwnerWindow } from "~/lib/ownerWindow";
export { PanelLayoutControls, type PanelLayoutControlsProps } from "~/components/chat/PanelLayoutControls";
export { ThreadDetailsCard } from "~/components/chat/ThreadDetailsCard";
export { OrderedDetailsBlocks } from "~/components/chat/ThreadDetailsBlocks";
export { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
export { THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS } from "~/components/chat/threadDetailsPanelStyles";
export { ThreadDetailsSection } from "~/components/chat/ThreadDetailsSection";
export { ThreadDetailsContext, ThreadDetailsUsage } from "~/components/chat/ThreadDetailsUsage";
export { ThreadDetailsTasks } from "~/components/chat/ThreadDetailsTasks";
export { findLatestTaskList } from "~/session-logic";
export { selectThreadPanelOpen } from "~/rightPanelStore";
export { primaryServerKeybindingsAtom } from "~/state/server";
export { useQuietThreadVisibleTurnItems, useThreadRelationshipShells } from "~/state/entities";
export { PopoverCreateHandle } from "~/components/ui/popover";
export { resolveShortcutCommand } from "~/keybindings";
export { isElectron } from "~/env";
export { isLocalEnvironmentDisabled } from "~/localEnvironment";
export { APP_DISPLAY_NAME, APP_VERSION, ECHO_TRADEMARK_NOTICE } from "~/branding";
export { navigateHistory, useCanNavigateHistory } from "~/navigationHistory";
export { useDelayedStatus } from "~/hooks/useDelayedStatus";
export { useHandleNewThread } from "~/hooks/useHandleNewThread";
export { useScratchProject } from "~/hooks/useScratchProject";
export { useThreadActions } from "~/hooks/useThreadActions";
export { getClientSettings, useClientSettings, updateClientSettings } from "~/hooks/useSettings";
export { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";
export {
  composerDraftHasUserContent,
  useComposerDraftStore,
  useThreadHasUnsentDraft,
  type ComposerThreadDraftState,
  type DraftId,
  type DraftSessionState,
} from "~/composerDraftStore";
export { discardComposerDraft } from "~/lib/discardComposerDraft";
export { copyThreadReference } from "~/lib/copyThreadReference";
export { openCommandPalette } from "~/commandPaletteBus";
export { dispatchCommandPalette, isCommandPaletteMounted } from "~/commandPaletteStore";
export { draftTerminalLabel, useDraftTerminalLabels } from "~/components/sidebar/SidebarDraftBlock";
export { ComposerHandleContext } from "~/composerHandleContext";
export { BackgroundThreadContext, HiddenThreadContext } from "~/components/chat/backgroundThread";
export { GlobalVoiceInputIndicator } from "~/components/chat/GlobalVoiceInputIndicator";
export { retainThreadFindForRoute } from "~/components/chat/threadFindStore";
export { ThreadLinkPrompt } from "~/components/promptLinks/ThreadLinkPrompt";
export { ThreadRouteView } from "~/components/ThreadRouteView";
export { useOpenThreadFamily } from "~/components/ThreadRouteView";
export { RelativeTime } from "~/components/RelativeTime";
export { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
export {
  resolveSideThreadOpenTarget,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
export { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
export { useEnvironmentScope } from "~/state/session";
export { useEnvironment } from "~/state/environments";
export { ThreadSubagentsPanel } from "~/components/chat/ThreadSubagentsPanel";
export { LinkedThread } from "~/components/chat/LinkedThreadPane";
export { linkedThreadSurface, linkedThreadRouteParams } from "~/linkedThreadSurface";
export { useDiffPanelStore } from "~/diffPanelStore";
export {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "~/components/sidebar/mainAppLocation";
export { buildThreadRouteParams, resolveThreadRouteTarget } from "~/threadRoutes";
export { T3Wordmark } from "~/components/T3Wordmark";
export { default as ChatView } from "~/components/ChatView";
export { default as ChatMarkdown } from "~/components/ChatMarkdown";
export { ComposerBanner } from "~/components/chat/ComposerBanner";
export { ComposerControl, ComposerControlIcon } from "~/components/chat/ComposerControl";
export { ComposerSurface, composerMainSurfaceClassName } from "~/components/chat/ComposerSurface";
export { forwardWheelToTimeline } from "~/components/chat/timelineMinimapWheel";
export { isTimelineScrollTarget } from "~/components/chat/timelineScrollTarget";
export {
  createPageScrollController,
  getTimelinePageScrollKey,
} from "~/components/chat/pageScrollController";
export { CommandBlock } from "~/components/CommandBlock";
export { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
export { TraitsPicker } from "~/components/chat/TraitsPicker";
export { runtimeModeConfig, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
export { StyledDiffCodeView } from "~/components/diffs/StyledDiffCodeView";
export { ProjectFavicon } from "~/components/ProjectFavicon";
export { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
export { ConnectionStatusDot, connectionPhaseDotClassName } from "~/components/ConnectionStatusDot";
export {
  ServerUpdateAction,
  ServerUpdatesAction,
  type ServerUpdateTarget,
} from "~/components/ServerUpdateAction";
export { AppRouteModal, AppRouteModalClose } from "~/components/AppRouteModal";
export { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
export { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
export { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
export { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
export { useResizeDrag } from "~/hooks/useResizeDrag";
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
export { PendingSyncLabel, TopStatusIcon, WorkingDuration } from "~/components/sidebar/SidebarThreadRow";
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
export { ConnectionsSettings } from "~/components/settings/ConnectionsSettings";
export { AddEnvironmentDialog } from "~/components/settings/AddEnvironmentDialog";
export { EnvironmentRow, EnvironmentTransportLabel } from "~/components/settings/EnvironmentRow";
export { FoldedSettingsSection } from "~/components/settings/FoldedSettingsSection";
export { LoadBalancingSettings } from "~/components/settings/LoadBalancingSettings";
export { LocalEnvironmentSetting } from "~/components/settings/LocalEnvironmentSetting";
export { ProjectActionsSettings } from "~/components/settings/ProjectActionsSettings";
export { ProjectSettingsPanel } from "~/components/settings/ProjectSettingsPanel";
export { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
export { ITEM_ROW_CLASSNAME } from "~/components/settings/itemRows";
export type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
export { PullRequestRoutingSettings } from "~/components/settings/PullRequestRoutingSettings";
export { SavedBackendListRow } from "~/components/settings/SavedEnvironmentRows";
export { ScopedSwitch } from "~/components/settings/ScopedSwitch";
export { SettingsBreadcrumb } from "~/components/settings/SettingsBreadcrumb";
export { SettingsGroup } from "~/components/settings/SettingsGroup";
export { useSettingsRestore } from "~/components/settings/SettingsPanels";
export { SettingsScopeNotice } from "~/components/settings/SettingsScopeNotice";
export { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
export {
  SETTINGS_DEVICE_ONLY_PATHS,
  ScopeMenu as SettingsScopeMenu,
} from "~/components/settings/SettingsScopeSentence";
export { PageEmptyState } from "~/components/PageEmptyState";
export type { SettingsScopeSearch } from "~/components/settings/settingsScope";
export {
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "~/components/settings/settingsScopeNavigation";
export { handleSettingsSectionKeyDown } from "~/components/settings/settingsSectionNavigation";
export {
  ALL_ENVIRONMENTS_VALUE,
  selectEnvironmentAxis,
} from "~/components/settings/settingsScopeAxis";
export {
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  revealSettingsSearchTarget,
  searchSettings,
  settingsNavGroups,
  useSearchableSetting,
  type SettingsPath,
  type SettingsSearchItem,
} from "~/components/settings/settingsSearch";
export {
  useAvailableSettingsSearchItems,
  useHasMcpGatewayEnvironment,
  useHasSecretProvidersEnvironment,
} from "~/components/settings/useAvailableSettingsSearchItems";
export { useRenderedSettingsPathname } from "~/components/settings/useRenderedSettingsPathname";
export { useSettingsSectionPrefetch } from "~/components/settings/useSettingsSectionPrefetch";
export {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";
export { commitNumberFieldOnEnter } from "~/components/settings/commitNumberFieldOnEnter";
export {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  scrollToSettingsTarget,
} from "~/components/settings/settingsLayout";
export { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
export { Badge } from "~/components/ui/badge";
export { Button, InlineButton } from "~/components/ui/button";
export { Calendar } from "~/components/ui/calendar";
export { Checkbox, CheckboxMark } from "~/components/ui/checkbox";
export {
  Combobox,
  ComboboxClear,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxListVirtualized,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxStatus,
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
export { Kbd, KbdGroup } from "~/components/ui/kbd";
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
export { PickerRowContent } from "~/components/ui/picker-row-content";
export {
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
export { QRCodeSvg } from "~/components/ui/qr-code";
export { RefreshIcon } from "~/components/ui/refresh-icon";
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
export { Separator } from "~/components/ui/separator";
export { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
export {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
export {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "~/components/ui/sidebar";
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
export { msg as t3Msg } from "gt-react";
export { Toggle, ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
export {
  Tooltip,
  TooltipPopup,
  TooltipScrollDismissArea,
  TooltipTrigger,
} from "~/components/ui/tooltip";
export { WizardFooter, WizardHeader, WizardPopup, WizardSteps } from "~/components/ui/wizard";
export {
  readThreadShell,
  useAssistantMessageText,
  useProjects as useT3Projects,
  useQuietThreadShell,
  useQuietThreadProjection,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useServerConfigs as useT3ServerConfigs,
  useThreadShell,
  useThreadHistory,
  useThreadError,
  useThreadShells as useT3ThreadShells,
  useVisibleThreadShells,
  useThreadStatus,
  useThreadVisibleTurnItems,
  waitForThreadShell,
} from "~/state/entities";
export { presentThreadShellFromProjection } from "~/components/ChatView.logic";
export { threadEnvironment } from "~/state/threads";
export { useOrchestrationCommand } from "~/state/use-orchestration-command";
export {
  pickSnoozePreset as pickT3SnoozePreset,
  resolveSnoozePresets as resolveT3SnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset as T3SnoozePreset,
} from "~/components/Sidebar.snooze";
export { requestCustomSnooze } from "~/components/customSnoozeDialogStore";
export {
  type EnvironmentPresentation,
  readEnvironment,
  readPrimaryEnvironmentId,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironment,
  usePrimaryEnvironmentId,
} from "~/state/environments";
export {
  readPreparedConnection,
  useEnvironmentScopeDenied,
  usePreparedConnection,
} from "~/state/session";
export { connectionAtomRuntime } from "~/connection/runtime";
export { appAtomRegistry } from "~/rpc/atomRegistry";
export { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
export { isScratchProject } from "@t3tools/client-runtime/state/projects";
export { ManagedRelay } from "@t3tools/client-runtime/relay";
export type {
  PreparedConnection,
  PreparedHttpAuthorization,
} from "@t3tools/client-runtime/connection";
export { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
export { useAtomValue } from "@effect/atom-react";
export { environmentPresentations } from "~/state/presentation";
export { useUsage } from "~/state/usage";
export { readUsagePagePreferences } from "~/components/usage/usagePagePreferences";
export { PROVIDER_PRESENTATION } from "~/components/usage/usageProviders";
export { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
export { providerClients } from "~/components/settings/providerDriverMeta";
export { useAtomCommand } from "~/state/use-atom-command";
export { environmentCatalog } from "~/connection/catalog";
export { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
export { requestConfirmDialog } from "~/confirmDialog";
export { providerInstanceEntriesFor } from "~/providerInstances";
export { getCustomModelOptionsByInstance } from "~/modelSelection";
export { scopeProjectRef, scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
export {
  CommandId,
  DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT,
  MAX_WORKFLOW_SKIPPED_RUNS_KEPT,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
export { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
export { resolveEventKeys } from "@t3tools/shared/keybindings";
export { useRightPanelStore } from "~/rightPanelStore";
export type { SidebarRouteReveal } from "~/components/sidebar/routeReveal";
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
export const ProjectIconPickerDialog = lazy(() =>
  import("~/components/settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);
export { lucideIconByName } from "~/lib/lucideIconByName";
export { projectIconColorClassName } from "~/projectIconColors";
export { attachSidebarTree } from "~/lib/sidebarTree";
export { contextMenuSourceOf } from "~/contextMenuSource";
export { msg, T } from "gt-react";
export { ProjectMonogram as NativeMonogram } from "~/components/ProjectMonogram";
export { useSetEnvironmentPinned } from "~/hooks/useEnvironmentPin";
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
export { readEnvironmentScope, readEnvironmentScopeDenied, useEnvironmentSessionState } from "~/state/session";
export { resolveDesktopPairingUrl } from "~/components/settings/pairingUrls";
export { parsePairingUrlFields } from "~/components/settings/ConnectionsSettings.logic";
