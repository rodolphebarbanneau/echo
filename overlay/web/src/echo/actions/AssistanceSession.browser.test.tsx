import type {
  Action,
  ActionId,
  EnvironmentId,
  IsoDateTime,
  ManagedThread,
  ProjectId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import { expect, it } from "vite-plus/test";
import { emptyEchoState } from "@echo/client/sync";
import { render } from "../../../test/render";
import {
  AssistanceNotice,
  BrowserAccess,
  type SharedBrowserNavigation,
  SharedBrowserView,
} from "./AssistanceSession";
import { assistanceWorker, type PreviewState } from "./sharedBrowser";

const actions = new Map<ActionId, Action>();
const state = { ...emptyEchoState(), actions };

const environmentId = "remote" as EnvironmentId;
const threadId = "helper-thread" as ThreadId;
const spaceId = "project" as SpaceId;
const ref = { environmentId, threadId };
const action: Action = {
  id: "request" as ActionId,
  spaceId,
  environmentId,
  threadId: null,
  source: "engine",
  sourceRef: null,
  dedupeKey: "assistance:request",
  checkId: null,
  kind: "approval",
  ask: "Open a supervised browser?",
  summary: "",
  options: [{ id: "approve", label: "Start" }],
  status: "resolved",
  resolvedBy: "user",
  resolution: { optionId: "approve" },
  createdAt: "2026-03-04T10:00:00Z" as IsoDateTime,
  resolvedAt: "2026-03-04T10:01:00Z" as IsoDateTime,
  effect: {
    kind: "launch_thread",
    supervisedAssistance: true,
    purpose: "helper",
    environmentId,
    projectId: "project" as ProjectId,
    prompt: "Check setup",
  },
  rank: 0,
  steps: [],
  evidence: [],
  undo: null,
  snoozedUntil: null,
  recommendation: null,
  payloadDigest: null,
};
const helper: ManagedThread = {
  ...ref,
  spaceId,
  managed: true,
  launchedByEcho: true,
  purpose: "helper",
  assistanceActionId: action.id,
  autoFollowUps: 0,
  reviewRound: 0,
};
const tab = {
  threadId,
  tabId: "existing-tab",
  runtime: "server",
  automationOwner: [environmentId, "mcp-session", threadId].join("\u0000"),
  navStatus: { _tag: "Idle" },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-03-04T10:01:00Z",
} as const;
const preview: PreviewState = {
  listLoaded: true,
  serverEpoch: "current",
  sessions: { [tab.tabId]: tab },
  closingTabIds: new Set<string>(),
  suppressedTabIds: new Set<string>(),
};
const route = {
  to: "/$environmentId/$threadId",
  params: ref,
  state: { echoThreadScope: { spaceId } },
};

function browser() {
  const events: unknown[] = [];
  const source = { current: preview };
  const navigation: SharedBrowserNavigation = {
    read(target) {
      events.push(["read", target]);
      return source.current;
    },
    activate: (target, id) => events.push(["activate", target, id]),
    openBrowser: (target, id) => events.push(["open", target, id]),
    dock: (target) => events.push(["dock", target]),
    warn: (message) => events.push(["warning", message]),
    navigate: (options) => events.push(["navigate", options]),
  };
  return {
    events,
    source,
    props: { worker: helper, embedded: false, state: preview, navigation },
  };
}

it("withdraws a tab when its broker assignment no longer matches the helper", async () => {
  const { events, props } = browser();
  await using screen = await render(<SharedBrowserView {...props} />);
  const open = screen.getByRole("button", { name: "Open shared browser" });
  await expect.element(open).toBeVisible();
  const automationOwner = [environmentId, "mcp-session", "another-helper"].join("\u0000");
  const state = { ...preview, sessions: { [tab.tabId]: { ...tab, automationOwner } } };
  await screen.rerender(<SharedBrowserView {...props} state={state} />);
  await expect.element(open).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("No shared tab is available.", { exact: false }))
    .toBeVisible();
  expect(events).toEqual([]);
});

it.each(["approval", "embedded helper"])(
  "opens the exact existing tab from the %s",
  async (entry) => {
    const { events, props } = browser();
    const other = {
      ...helper,
      threadId: "other" as ThreadId,
      assistanceActionId: "older" as ActionId,
    };
    const embedded = entry === "embedded helper";
    const worker = embedded ? helper : assistanceWorker(action, [other, helper]);
    if (!worker) throw new Error("Expected a helper for this approval.");
    await using screen = await render(
      <BrowserAccess allowed available>
        <SharedBrowserView {...props} worker={worker} embedded={embedded} />
      </BrowserAccess>,
    );
    const link = screen.getByRole("button", { name: "Open helper thread" });
    if (embedded) await expect.element(link).not.toBeInTheDocument();
    else await expect.element(link).toBeVisible();
    expect(events).toEqual([]);
    await screen.getByRole("button", { name: "Open shared browser" }).click();
    expect(events).toEqual([
      ["read", ref],
      ["activate", ref, tab.tabId],
      ["open", ref, tab.tabId],
      ["dock", ref],
      ["navigate", route],
    ]);
  },
);

it("opens the helper thread alone without touching the browser", async () => {
  const { events, props } = browser();
  await using screen = await render(<SharedBrowserView {...props} />);
  await screen.getByRole("button", { name: "Open helper thread" }).click();
  expect(events).toEqual([["navigate", route]]);
});

it.each([
  ["reconnected server", { serverEpoch: "replacement" }],
  ["hidden tab", { sessions: { [tab.tabId]: { ...tab, reveal: false } } }],
  ["other helper", { sessions: { [tab.tabId]: { ...tab, threadId: "other" } } }],
  [
    "different MCP session for the same helper",
    {
      sessions: {
        [tab.tabId]: { ...tab, automationOwner: [environmentId, "other", threadId].join("\u0000") },
      },
    },
  ],
  ["missing tab", { sessions: {} }],
  ["another available tab", { sessions: { replacement: { ...tab, tabId: "replacement" } } }],
] as const)(
  "rechecks before activating a tab after a change to the preview (%s)",
  async (_, change) => {
    const { events, props, source } = browser();
    await using screen = await render(<SharedBrowserView {...props} />);
    source.current = { ...preview, ...change };
    await screen.getByRole("button", { name: "Open shared browser" }).click();
    expect(events).toEqual([
      ["read", ref],
      ["warning", "This shared tab is no longer available."],
    ]);
  },
);

function UnexpectedSession(): never {
  throw new Error("Protected browser sessions must not mount without access.");
}

it.each(["denied permission", "missing viewer"])(
  "avoids all session reads with %s",
  async (reason) => {
    await using screen = await render(
      <BrowserAccess
        allowed={reason !== "denied permission"}
        available={reason !== "missing viewer"}
      >
        <UnexpectedSession />
      </BrowserAccess>,
    );
    await expect.element(screen.getByText(/device with browser access/)).toBeVisible();
    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  },
);

it("keeps an expired request out of the helper session", async () => {
  const expired: Action = { ...action, status: "expired", resolution: null };
  expect(assistanceWorker(expired, [helper])).toBeNull();
  await using screen = await render(<AssistanceNotice state={state} action={expired} />);
  await expect.element(screen.getByText(/approval expired/)).toBeVisible();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
});

it("identifies the exact failed approval even if the worker has no receipt yet", async () => {
  const approved = { ...action, deliveryId: "delivery-1" };
  const notice: Action = {
    ...action,
    id: "notice" as ActionId,
    sourceRef: approved.id,
    dedupeKey: "delivery:delivery-1",
    kind: "failed",
    status: "open",
    effect: null,
    summary: "The approval expired before the browser started.",
  };
  actions.set(notice.id, notice);
  await using screen = await render(
    <AssistanceNotice state={state} action={{ ...approved, deliveryId: "another" }} />,
  );
  await expect.element(screen.getByText(/link appears here/)).toBeVisible();
  await screen.rerender(<AssistanceNotice state={state} action={approved} />);
  await expect.element(screen.getByText(/expired before/)).toBeVisible();
  await expect.element(screen.getByText(/link appears here/)).not.toBeInTheDocument();
  actions.clear();
});
