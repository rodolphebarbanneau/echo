import type { BuiltinWidgetSlug, EchoProjectId } from "@echo/contracts";
import { Outlet, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  ArchiveIcon,
  BlocksIcon,
  BotIcon,
  CalendarClockIcon,
  FileDiffIcon,
  FlaskConicalIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  InfoIcon,
  KeyRoundIcon,
  KeyboardIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MicIcon,
  PaletteIcon,
  PanelsTopLeftIcon,
  PlugIcon,
  RotateCcwIcon,
  SearchIcon,
  ServerIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SmartphoneIcon,
  WrenchIcon,
  XIcon,
  createLucideIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useEcho } from "../EchoProvider";
import { BUILTIN_WIDGET_TITLES } from "../boards/BuiltinWidgets";
import { ECHO_BREADCRUMB_LINK_CLASS } from "../components/EchoPageHeader";
import {
  AppRouteModal,
  AppRouteModalClose,
  Button,
  Kbd,
  PickerRowContent,
  SETTINGS_DEVICE_ONLY_PATHS,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  SettingsBreadcrumb,
  SettingsPageContainer,
  SettingsScopeNotice,
  SettingsScopeProvider,
  SidebarContent,
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  cn,
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  handleSettingsSectionKeyDown,
  isSettingsSearchScopeAvailable,
  normalizeSearchText,
  resolveEventKeys,
  revealSettingsSearchTarget,
  scrollToSettingsTarget,
  searchSettings,
  settingsNavGroups,
  useAvailableSettingsSearchItems,
  useEnvironments,
  useHasMcpGatewayEnvironment,
  useHasSecretProvidersEnvironment,
  useRenderedSettingsPathname,
  useSettingsProjectGroups,
  useSettingsRestore,
  useSettingsScope,
  useSettingsSectionPrefetch,
  workspaceAreaProps,
  type SettingsPath,
  type SettingsScopeSearch,
} from "../t3";

const ECHO_WIDGETS_PATH = "/settings/widgets" as const;

type EchoSettingsNavPath = SettingsPath | typeof ECHO_WIDGETS_PATH;

interface EchoSettingsNavGroup {
  readonly id: string;
  readonly heading: string;
  readonly headingHidden?: true;
  readonly paths: ReadonlyArray<EchoSettingsNavPath>;
}

interface EchoSearchResultEntry {
  readonly id: string;
  readonly title: string;
  readonly sectionLabel: string;
  readonly to: EchoSettingsNavPath;
  readonly targetId?: string | undefined;
}

const ECHO_WIDGETS_SEARCH_FIELDS = [
  "widgets",
  "echo",
  "custom widget",
  "custom widgets",
  "board",
  "boards",
  "widget studio",
  "widget builder",
  "built-in panels",
  "import widget",
] as const;

const SnapShotIcon = createLucideIcon("snap-shot", [
  [
    "path",
    {
      d: "M8 3H6a3 3 0 0 0-3 3v2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2",
      key: "capture-frame",
    },
  ],
  ["rect", { width: "10", height: "8", x: "7", y: "8", rx: "2", key: "window" }],
  ["circle", { cx: "12", cy: "12", r: "1.5", key: "lens" }],
]);

const SETTINGS_SECTION_ICONS: Readonly<
  Record<EchoSettingsNavPath, ComponentType<{ className?: string }>>
> = {
  "/settings/general": Settings2Icon,
  "/settings/diagnostics": WrenchIcon,
  "/settings/voice": MicIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/chat": MessageSquareTextIcon,
  "/settings/diffs": FileDiffIcon,
  "/settings/projects": PanelsTopLeftIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/snap-shot": SnapShotIcon,
  "/settings/widgets": BlocksIcon,
  "/settings/providers": BotIcon,
  "/settings/tools": PlugIcon,
  "/settings/threads": MessagesSquareIcon,
  "/settings/browser": GlobeIcon,
  "/settings/devices": SmartphoneIcon,
  "/settings/scheduled-tasks": CalendarClockIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/worktrees": FolderTreeIcon,
  "/settings/connections": ServerIcon,
  "/settings/access": ShieldCheckIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/labs": FlaskConicalIcon,
  "/settings/about": InfoIcon,
  "/settings/archived": ArchiveIcon,
};

const SETTINGS_DETAIL_PAGE_PARENTS: Readonly<Record<string, EchoSettingsNavPath>> = {
  "/settings/diagnostics": "/settings/maintenance",
  "/settings/open-source-licenses": "/settings/about",
};

function normalizeSettingsPathname(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

export function isEchoWidgetsSettingsPath(pathname: string): boolean {
  const normalized = normalizeSettingsPathname(pathname);
  return normalized === ECHO_WIDGETS_PATH || normalized.startsWith(`${ECHO_WIDGETS_PATH}/`);
}

export function isEchoWidgetDetailSettingsPath(pathname: string): boolean {
  const normalized = normalizeSettingsPathname(pathname);
  return (
    normalized.startsWith(`${ECHO_WIDGETS_PATH}/`) &&
    normalized.length > `${ECHO_WIDGETS_PATH}/`.length
  );
}

export interface EchoSettingsModalChromeValue {
  readonly renderBreadcrumb: () => ReactNode;
  readonly renderCloseButton: () => ReactNode;
}

const EchoSettingsModalChromeContext = createContext<EchoSettingsModalChromeValue | null>(null);

export function useEchoSettingsModalChrome(): EchoSettingsModalChromeValue | null {
  return useContext(EchoSettingsModalChromeContext);
}

export function isDeviceOnlySettingsPath(pathname: string): boolean {
  const normalized = normalizeSettingsPathname(pathname);
  return SETTINGS_DEVICE_ONLY_PATHS.has(normalized) || isEchoWidgetsSettingsPath(normalized);
}

function scrollResultIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function SettingsSectionIcon({ to }: { readonly to: EchoSettingsNavPath }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return <Icon className="size-4 shrink-0 text-(--sidebar-icon-color)" />;
}

function matchWidgetsSettingsSearch(query: string): number {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return 0;
  const tokens = normalizedQuery.split(" ");
  const normalizedFields = ECHO_WIDGETS_SEARCH_FIELDS.map(normalizeSearchText);
  if (!tokens.every((token) => normalizedFields.some((field) => field.includes(token)))) {
    return 0;
  }
  const title = "widgets";
  if (title === normalizedQuery) return 5;
  if (title.startsWith(normalizedQuery)) return 4;
  if (title.includes(normalizedQuery)) return 3;
  if (normalizedFields.some((field) => field.includes(normalizedQuery))) return 2;
  return 1;
}

function EchoSettingsSidebarNav({ pathname }: { readonly pathname: string }) {
  const m = useMessages();
  const navArea = workspaceAreaProps("settings-nav", 0, "Settings sections");
  const navigate = useNavigate();
  const router = useRouter();
  const preloadSection = useSettingsSectionPrefetch();
  const currentHash = useLocation({ select: (location) => location.hash });
  const normalizedPathname = normalizeSettingsPathname(pathname);
  const activePath = SETTINGS_DETAIL_PAGE_PARENTS[normalizedPathname] ?? normalizedPathname;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [compactSearchOpen, setCompactSearchOpen] = useState(false);
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const [scrollActiveResult, setScrollActiveResult] = useState(true);

  const searchableItems = useAvailableSettingsSearchItems();
  const upstreamNavGroups = settingsNavGroups(
    useHasSecretProvidersEnvironment(),
    useHasMcpGatewayEnvironment(),
  );

  const navGroups: Array<EchoSettingsNavGroup> = upstreamNavGroups.map((group, idx) => {
    if (idx !== 0) {
      return {
        id: `upstream-${idx}`,
        heading: m(group.heading),
        ...(group.headingHidden ? { headingHidden: true as const } : {}),
        paths: group.paths,
      };
    }
    const paths: Array<EchoSettingsNavPath> = [...group.paths];
    const snapshotIndex = paths.indexOf("/settings/snap-shot");
    if (snapshotIndex >= 0) {
      paths.splice(snapshotIndex + 1, 0, ECHO_WIDGETS_PATH);
    } else {
      paths.push(ECHO_WIDGETS_PATH);
    }
    return {
      id: `upstream-${idx}`,
      heading: m(group.heading),
      ...(group.headingHidden ? { headingHidden: true as const } : {}),
      paths,
    };
  });

  const upstreamResults = searchSettings(query, searchableItems, m);
  const widgetsMatchRank = matchWidgetsSettingsSearch(query);
  const results: Array<EchoSearchResultEntry> = upstreamResults.map((item) => ({
    id: item.id,
    title: m(item.title),
    sectionLabel: m(SETTINGS_SECTION_LABELS[item.to]),
    to: item.to,
    targetId: item.targetId,
  }));

  if (widgetsMatchRank > 0) {
    const widgetsEntry: EchoSearchResultEntry = {
      id: "echo-widgets",
      title: "Widgets",
      sectionLabel: "Settings",
      to: ECHO_WIDGETS_PATH,
    };
    if (widgetsMatchRank >= 2) {
      results.unshift(widgetsEntry);
    } else {
      results.push(widgetsEntry);
    }
  }

  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  if (activeResultIndex > maxResultIndex) {
    setScrollActiveResult(true);
    setActiveResultIndex(maxResultIndex);
  }
  const activeSearchResult = isSearching ? results[activeResultIndex] : undefined;

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const eventKeys = resolveEventKeys(event);
      const isFindShortcut =
        eventKeys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      const isSlashShortcut =
        eventKeys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-context-menu="true"], [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      setCompactSearchOpen(true);
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (compactSearchOpen) searchInputRef.current?.focus();
  }, [compactSearchOpen]);

  const handlePreloadSection = (to: EchoSettingsNavPath) => {
    if (to === ECHO_WIDGETS_PATH) {
      void router.preloadRoute({ to: ECHO_WIDGETS_PATH });
      return;
    }
    preloadSection(to);
  };

  const handleSectionClick = (to: EchoSettingsNavPath) => {
    if (to === ECHO_WIDGETS_PATH) {
      void navigate({
        to: ECHO_WIDGETS_PATH,
        hash: "",
        replace: true,
      });
      return;
    }
    if (to === "/settings/projects") {
      void navigate({
        to: "/settings/projects",
        search: () => ({
          project: undefined,
          machine: undefined,
          checkout: undefined,
          echoProject: undefined,
        }),
        hash: "",
        replace: true,
        hashScrollIntoView: false,
      });
      return;
    }
    void navigate({
      to,
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setScrollActiveResult(true);
    setActiveResultIndex(0);
  };

  const handleSearchResultClick = (entry: EchoSearchResultEntry) => {
    clearSearch();
    setCompactSearchOpen(false);
    if (entry.to === ECHO_WIDGETS_PATH) {
      void navigate({
        to: ECHO_WIDGETS_PATH,
        hash: "",
        replace: true,
      });
      return;
    }
    const targetId = entry.targetId ?? entry.id;
    revealSettingsSearchTarget(targetId);
    if (normalizedPathname === entry.to && currentHash.replace(/^#/, "") === targetId) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: entry.to,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && (query || event.repeat)) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (activeResultIndex + 1) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) handlePreloadSection(result.to);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (activeResultIndex - 1 + results.length) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) handlePreloadSection(result.to);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result);
    }
  };

  return (
    <nav
      {...navArea}
      role="navigation"
      className={cn(
        "flex w-60 shrink-0 flex-col border-e bg-sidebar text-sidebar-foreground max-md:w-14",
        compactSearchOpen &&
          "max-md:absolute max-md:inset-y-0 max-md:start-0 max-md:z-10 max-md:w-full",
      )}
    >
      <SidebarContent className="overflow-x-hidden">
        <SidebarGroup>
          <div className="flex flex-col gap-2">
            <div
              className={cn(
                "flex h-8 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                !compactSearchOpen && "max-md:hidden",
              )}
            >
              <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground/80" />
              <SidebarInput
                ref={searchInputRef}
                nativeInput
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setScrollActiveResult(true);
                  setActiveResultIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                onFocus={() => setCompactSearchOpen(true)}
                onBlur={() => {
                  if (!isSearching) setCompactSearchOpen(false);
                }}
                placeholder="Search"
                aria-label="Search settings"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={isSearching && hasResults}
                aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
                aria-activedescendant={
                  activeSearchResult
                    ? `settings-search-result-${activeSearchResult.id}`
                    : undefined
                }
                className="min-w-0 flex-1"
              />
              {isSearching ? (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  className="shrink-0"
                  aria-label="Clear settings search"
                  onClick={() => {
                    clearSearch();
                    searchInputRef.current?.focus();
                  }}
                >
                  <XIcon className="size-3" />
                </Button>
              ) : (
                <Kbd>/</Kbd>
              )}
            </div>
            {isSearching && results.length === 0 ? (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                No settings found
              </p>
            ) : null}
            {isSearching ? (
              <SidebarMenu
                id={hasResults ? "settings-search-results" : undefined}
                role={hasResults ? "listbox" : undefined}
                aria-label={hasResults ? "Settings search results" : undefined}
              >
                {results.map((item, index) => (
                  <SidebarMenuItem
                    key={item.id}
                    role="presentation"
                    ref={
                      scrollActiveResult && index === activeResultIndex
                        ? scrollResultIntoView
                        : undefined
                    }
                  >
                    <SidebarMenuButton
                      id={`settings-search-result-${item.id}`}
                      role="option"
                      aria-selected={index === activeResultIndex}
                      tabIndex={-1}
                      size="sm"
                      isActive={index === activeResultIndex}
                      className="h-auto min-h-10"
                      onMouseMove={() => {
                        setScrollActiveResult(false);
                        setActiveResultIndex(index);
                      }}
                      onPointerEnter={() => handlePreloadSection(item.to)}
                      onClick={() => handleSearchResultClick(item)}
                    >
                      <PickerRowContent
                        icon={<SettingsSectionIcon to={item.to} />}
                        title={
                          <span className="truncate text-sm font-medium text-sidebar-foreground">
                            {item.title}
                          </span>
                        }
                        description={
                          <span className="truncate text-2xs text-sidebar-muted-foreground/75">
                            {item.sectionLabel}
                          </span>
                        }
                      />
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            ) : (
              <div className="flex flex-col gap-4">
                {compactSearchOpen ? null : (
                  <SidebarMenu className="md:hidden">
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        aria-label="Search settings"
                        onClick={() => setCompactSearchOpen(true)}
                      >
                        <SearchIcon />
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                )}
                <div onKeyDown={handleSettingsSectionKeyDown} className="flex flex-col gap-4">
                  {navGroups.map((group, index) => (
                    <div
                      key={group.id}
                      className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4 max-md:first:border-t-0 max-md:first:pt-0"
                    >
                      <h3
                        id={`settings-nav-group-${index}`}
                        className={cn(
                          "px-2 text-xs font-medium text-sidebar-muted-foreground/80",
                          group.headingHidden ? "sr-only" : !compactSearchOpen && "max-md:sr-only",
                        )}
                      >
                        {group.heading}
                      </h3>
                      <div role="group" aria-labelledby={`settings-nav-group-${index}`}>
                        <SidebarMenu>
                          {group.paths.map((to) => {
                            const Icon = SETTINGS_SECTION_ICONS[to];
                            const isActive = activePath === to || activePath.startsWith(`${to}/`);
                            const navLabel =
                              to === ECHO_WIDGETS_PATH ? "Widgets" : m(SETTINGS_NAV_LABELS[to]);
                            return (
                              <SidebarMenuItem key={to}>
                                <SidebarMenuButton
                                  data-settings-section={to}
                                  aria-current={isActive ? "page" : undefined}
                                  isActive={isActive}
                                  onPointerEnter={() => handlePreloadSection(to)}
                                  onFocus={() => handlePreloadSection(to)}
                                  onClick={() => handleSectionClick(to)}
                                >
                                  <Icon />
                                  <span
                                    className={cn(
                                      "truncate",
                                      !compactSearchOpen && "max-md:sr-only",
                                    )}
                                  >
                                    {navLabel}
                                  </span>
                                </SidebarMenuButton>
                              </SidebarMenuItem>
                            );
                          })}
                        </SidebarMenu>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </SidebarGroup>
      </SidebarContent>
    </nav>
  );
}

function EchoSettingsBreadcrumb({ pathname }: { readonly pathname: string }) {
  const navigate = useNavigate();
  const { state } = useEcho();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const { search } = useSettingsScope();
  const projectGroups = useSettingsProjectGroups();
  const normalizedPathname = normalizeSettingsPathname(pathname);

  if (normalizedPathname === "/settings/projects") {
    const echoProjectId = new URLSearchParams(searchStr).get("echoProject");
    const matchedEchoProject = echoProjectId
      ? (state.projects.get(echoProjectId as EchoProjectId) ?? null)
      : null;
    const matchedRepoGroup =
      !matchedEchoProject && search.project
        ? (projectGroups.find((g) => g.projectKey === search.project) ?? null)
        : null;
    const activeProjectLabel = matchedEchoProject?.name ?? matchedRepoGroup?.displayName ?? null;

    if (activeProjectLabel) {
      return (
        <WorkspaceBreadcrumb ariaLabel="Settings breadcrumb">
          <WorkspaceBreadcrumbItem>Settings</WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem>
            <button
              type="button"
              className={ECHO_BREADCRUMB_LINK_CLASS}
              onClick={() =>
                void navigate({
                  to: "/settings/projects",
                  search: () => ({
                    project: undefined,
                    machine: undefined,
                    checkout: undefined,
                    echoProject: undefined,
                  }),
                })
              }
            >
              Projects
            </button>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current className="truncate">
            <span className="truncate">{activeProjectLabel}</span>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      );
    }

    return (
      <WorkspaceBreadcrumb ariaLabel="Settings breadcrumb">
        <WorkspaceBreadcrumbItem>Settings</WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current className="truncate">
          Projects
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
    );
  }

  if (normalizedPathname === ECHO_WIDGETS_PATH) {
    return (
      <WorkspaceBreadcrumb ariaLabel="Settings breadcrumb">
        <WorkspaceBreadcrumbItem>Settings</WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current className="truncate">
          Widgets
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
    );
  }

  if (normalizedPathname.startsWith(`${ECHO_WIDGETS_PATH}/`)) {
    const rawSlug = normalizedPathname.slice(`${ECHO_WIDGETS_PATH}/`.length).split("/")[0] ?? "";
    const slug = decodeURIComponent(rawSlug);
    const matchedWidget = [...state.widgets.values()].find((w) => w.slug === slug) ?? null;
    const widgetTitle = matchedWidget
      ? matchedWidget.kind === "builtin"
        ? (BUILTIN_WIDGET_TITLES[matchedWidget.slug as BuiltinWidgetSlug] ?? matchedWidget.slug)
        : (matchedWidget.manifest?.title ?? matchedWidget.slug)
      : (BUILTIN_WIDGET_TITLES[slug as BuiltinWidgetSlug] ?? slug);

    return (
      <WorkspaceBreadcrumb ariaLabel="Settings breadcrumb">
        <WorkspaceBreadcrumbItem>Settings</WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem>
          <button
            type="button"
            className={ECHO_BREADCRUMB_LINK_CLASS}
            onClick={() => void navigate({ to: ECHO_WIDGETS_PATH })}
          >
            Widgets
          </button>
        </WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current className="truncate">
          <span className="truncate">{widgetTitle}</span>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
    );
  }

  return <SettingsBreadcrumb pathname={pathname} />;
}

function RestoreDeviceDefaultsButton({ onRestored }: { readonly onRestored: () => void }) {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore(onRestored);
  return (
    <Button
      size="xs"
      variant="ghost"
      disabled={changedSettingLabels.length === 0}
      onClick={() => void restoreDefaults()}
    >
      <RotateCcwIcon className="size-3.5" />
      <span className="max-sm:sr-only">Restore device defaults</span>
    </Button>
  );
}

function SettingsScopeBoundary({
  pathname,
  children,
}: {
  readonly pathname: string;
  readonly children: ReactNode;
}) {
  const { scope, connectedEnvironments } = useSettingsScope();
  const { environments } = useEnvironments();
  const m = useMessages();
  const hash = useLocation({
    select: (location) => (location.pathname === pathname ? location.hash : ""),
  });
  const searchTarget = getSettingsSearchTargetScope(hash);
  const agentFeedbackAvailability = searchTarget?.agentFeedbackOnly
    ? {
        eligibleEnvironmentIds: environments
          .filter(
            (environment) =>
              environment.connection.phase === "connected" &&
              environment.serverConfig?.environment.capabilities.agentFeedback === true,
          )
          .map((environment) => environment.environmentId),
        isTargetAvailable:
          connectedEnvironments.length > 0 &&
          connectedEnvironments.every(
            (environment) =>
              environment.serverConfig?.environment.capabilities.agentFeedback === true,
          ),
      }
    : null;
  const targetAvailability =
    agentFeedbackAvailability ??
    (searchTarget?.requiresThreadAutoSettlement
      ? getThreadAutoSettlementSearchAvailability(environments, scope)
      : null);

  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    targetAvailability &&
    !targetAvailability.isTargetAvailable
  ) {
    const title = m(searchTarget.title);
    return (
      <SettingsScopeNotice
        target="environment"
        targetId={hash}
        eligibleEnvironmentIds={targetAvailability.eligibleEnvironmentIds}
      >
        {targetAvailability.eligibleEnvironmentIds.length > 0
          ? `${title} requires a supporting environment. Choose one to continue.`
          : `${title} requires a supporting environment. Connect or update an environment to continue.`}
      </SettingsScopeNotice>
    );
  }

  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    !isSettingsSearchScopeAvailable(searchTarget.scope, scope.kind)
  ) {
    const target =
      searchTarget.scope === "environment" ||
      searchTarget.scope === "project" ||
      searchTarget.scope === "checkout"
        ? searchTarget.scope
        : "all";
    return (
      <SettingsScopeNotice target={target} targetId={hash}>
        {`${m(searchTarget.title)} is not available for the selected target. Choose its owning scope to continue.`}
      </SettingsScopeNotice>
    );
  }

  const normalizedPathname = normalizeSettingsPathname(pathname);
  if (isDeviceOnlySettingsPath(normalizedPathname) || normalizedPathname === "/settings/projects") {
    return children;
  }

  if (scope.kind === "unavailable") {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">{scope.message}</p>
      </SettingsPageContainer>
    );
  }

  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          Reconnect {scope.label} to change its settings.
        </p>
      </SettingsPageContainer>
    );
  }

  return children;
}

function EchoSettingsContentLayout() {
  const contentArea = workspaceAreaProps("settings", 1, "Settings content");
  const navPathname = useLocation({ select: (location) => location.pathname });
  const pathname = useRenderedSettingsPathname();
  const { search, environment } = useSettingsScope();
  const contentScopeKey = isEchoWidgetsSettingsPath(pathname)
    ? "widgets"
    : pathname === "/settings/diagnostics" ||
        pathname === "/settings/providers" ||
        pathname === "/settings/tools"
      ? environment?.environmentId
      : JSON.stringify(search);
  const [restoreSignal, setRestoreSignal] = useState(0);
  const routeOwnsHeader = isEchoWidgetDetailSettingsPath(pathname);

  return (
    <AppRouteModal label="Settings">
      <div className="relative flex min-h-0 flex-1">
        <EchoSettingsSidebarNav pathname={navPathname} />
        <div {...contentArea} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!routeOwnsHeader ? (
            <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
              <EchoSettingsBreadcrumb pathname={pathname} />
              <div className="ms-auto flex shrink-0 items-center gap-1">
                {pathname === "/settings/general" ? (
                  <RestoreDeviceDefaultsButton
                    onRestored={() => setRestoreSignal((value) => value + 1)}
                  />
                ) : null}
                <AppRouteModalClose />
              </div>
            </header>
          ) : null}
          <div key={`${contentScopeKey}:${restoreSignal}`} className="min-h-0 flex flex-1 flex-col">
            <EchoSettingsModalChromeContext
              value={{
                renderBreadcrumb: () => <EchoSettingsBreadcrumb pathname={pathname} />,
                renderCloseButton: () => <AppRouteModalClose />,
              }}
            >
              <SettingsScopeBoundary pathname={pathname}>
                <Outlet />
              </SettingsScopeBoundary>
            </EchoSettingsModalChromeContext>
          </div>
        </div>
      </div>
    </AppRouteModal>
  );
}

/**
 * Echo Settings Overlay Dialog shell (`/settings/*`).
 * Mirrors upstream T3 Code's Settings modal natively while integrating Echo's
 * Widgets library & Widget Studio (`/settings/widgets`, `/settings/widgets/$slug`)
 * and omitting T3 Connect cloud sign-in chrome.
 */
export function EchoSettingsShell({
  rawSearch,
  onScopeChange,
}: {
  readonly rawSearch: SettingsScopeSearch;
  readonly onScopeChange: (next: SettingsScopeSearch) => void;
}) {
  const pathname = useRenderedSettingsPathname();
  return (
    <SettingsScopeProvider
      search={rawSearch}
      singleEnvironment={
        pathname === "/settings/providers" ||
        pathname === "/settings/secrets" ||
        pathname === "/settings/tools"
      }
      deviceOnly={isDeviceOnlySettingsPath(pathname)}
      onChange={onScopeChange}
    >
      <EchoSettingsContentLayout />
    </SettingsScopeProvider>
  );
}
