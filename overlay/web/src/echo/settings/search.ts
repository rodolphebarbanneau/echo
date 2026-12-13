import { msg } from "gt-react";

export const orchestrationSettings = [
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
        "workers permissions runtime provider model effort reviews automation approvals ask small things routine tasks pushes publishing landing protected branches budgets",
      ),
    ],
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
    id: "sidebar-preset",
    to: "/settings/appearance",
    title: msg("Sidebar preset"),
    searchTerms: [msg("Echo Classic Custom layout")],
  },
  {
    id: "sidebar-sections",
    to: "/settings/appearance",
    title: msg("Sidebar sections"),
    searchTerms: [msg("Root Echo Spaces ordering visibility threads")],
  },
  {
    id: "space-rows",
    to: "/settings/appearance",
    title: msg("Space rows"),
    searchTerms: [msg("sidebar metadata activity projects")],
  },
  {
    id: "goal-rows",
    to: "/settings/appearance",
    title: msg("Goal rows"),
    searchTerms: [msg("progress checks status")],
  },
  {
    id: "action-rows",
    to: "/settings/appearance",
    title: msg("Action rows"),
    searchTerms: [msg("pending actions age urgency")],
  },
] as const;
