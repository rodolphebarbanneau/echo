import { msg } from "gt-react";

export const orchestrationSettings = [
  ...(typeof window !== "undefined" && window.desktopBridge?.echoWindow?.getCloseBehavior
    ? ([
        {
          id: "window-close-behavior",
          to: "/settings/general",
          desktopOnly: true,
          title: msg("When closing Echo"),
          searchTerms: [msg("system tray minimize background keep running ask quit close window")],
        },
      ] as const)
    : []),
  {
    id: "workspace-devices",
    to: "/settings/access",
    title: msg("Workspace devices"),
    searchTerms: [
      msg("invite pair connect phone browser QR code revoke device access permissions"),
    ],
  },
  {
    id: "workspaces",
    to: "/settings/workspaces",
    title: msg("Workspaces"),
    searchTerms: [
      msg("host switch workspace connect create rename backup restore automatic start"),
    ],
  },
  {
    id: "spaces",
    to: "/settings/spaces",
    title: msg("Spaces"),
    searchTerms: [msg("create open pin archive restore delete space settings")],
  },
  {
    id: "space-appearance",
    to: "/settings/spaces",
    title: msg("Space appearance"),
    searchTerms: [msg("icon image logo emoji monogram")],
  },
  {
    id: "space-accent",
    to: "/settings/spaces",
    title: msg("Space accent color"),
    searchTerms: [msg("appearance palette swatch")],
  },
  {
    id: "space-description",
    to: "/settings/spaces",
    title: msg("Space description"),
    searchTerms: [msg("summary details")],
  },
  {
    id: "space-projects",
    to: "/settings/spaces",
    title: msg("Linked projects"),
    searchTerms: [msg("link repository machine environment checkout")],
  },
  {
    id: "space-rules",
    to: "/settings/spaces",
    title: msg("Space rules and orchestration"),
    searchTerms: [
      msg(
        "workers permissions runtime provider model effort reviews rounds automation approvals ask small things routine tasks pushes publishing landing protected branches budgets",
      ),
    ],
  },
  {
    id: "space-budgets",
    to: "/settings/spaces",
    title: msg("Automation limits"),
    searchTerms: [
      msg("space wakes hour day follow-ups cap tool calls review rounds budgets unlimited"),
    ],
  },
  {
    id: "root-models",
    to: "/settings/spaces",
    title: msg("Root models"),
    searchTerms: [
      msg("orchestrator widget studio action questions ask first provider traits effort"),
    ],
  },
  {
    id: "space-models",
    to: "/settings/spaces",
    title: msg("Orchestrator & workers"),
    searchTerms: [msg("provider models reasoning effort traits review action questions ask first")],
  },
  {
    id: "root-budgets",
    to: "/settings/spaces",
    title: msg("Root automation limits"),
    searchTerms: [msg("root orchestrator wakes hour day tool calls limits budgets unlimited")],
  },
  {
    id: "space-worker-model",
    to: "/settings/spaces",
    title: msg("Worker model"),
    searchTerms: [msg("worker provider effort project default fallback")],
  },
  {
    id: "space-boards",
    to: "/settings/spaces",
    title: msg("Space boards"),
    searchTerms: [msg("default board order rename")],
  },
  {
    id: "widgets",
    to: "/settings/widgets",
    title: msg("Widgets"),
    searchTerms: [msg("library board studio build import custom widgets")],
  },
  {
    id: "sidebar-sections",
    to: "/settings/appearance",
    title: msg("Sections"),
    searchTerms: [
      msg(
        "sidebar layout Root Echo Orchestrator actions Spaces ordering visibility active working unassigned threads",
      ),
    ],
  },
  {
    id: "orchestrator-rows",
    to: "/settings/appearance",
    title: msg("Orchestrator rows"),
    searchTerms: [
      msg("sidebar card customize layout Root Space status goals actions working spacer"),
    ],
  },
  {
    id: "space-rows",
    to: "/settings/appearance",
    title: msg("Space rows"),
    searchTerms: [msg("sidebar customize layout metadata activity projects goals spacer")],
  },
  {
    id: "goal-rows",
    to: "/settings/appearance",
    title: msg("Goal rows"),
    searchTerms: [msg("sidebar customize layout progress checks status spacer")],
  },
  {
    id: "action-rows",
    to: "/settings/appearance",
    title: msg("Action rows"),
    searchTerms: [msg("sidebar customize layout pending actions age urgency due date spacer")],
  },
] as const;
