import "../../index.css";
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
import { page } from "vite-plus/test/browser";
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
const index = { serverEpoch: "current", revision: 3 };
const preview: PreviewState & { serverRevision: number } = {
  listLoaded: true,
  serverEpoch: "current",
  serverRevision: 4,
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
  const source = { current: preview, index };
  const navigation: SharedBrowserNavigation = {
    read(target) {
      events.push(["read", target]);
      return { state: source.current, index: source.index };
    },
    refresh: () => events.push(["refresh"]),
    activate: (target, id) => events.push(["activate", target, id]),
    openBrowser: (target, id) => events.push(["open", target, id]),
    dock: (target) => events.push(["dock", target]),
    warn: (message) => events.push(["warning", message]),
    navigate: (options) => events.push(["navigate", options]),
  };
  return {
    events,
    source,
    props: { worker: helper, embedded: false, state: preview, index, navigation },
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
  "displays the exact blank tab in the %s without leaving, then opens it in the helper thread",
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
    const dialog = page.getByRole("dialog", { name: "Shared browser" });
    await expect.element(dialog.getByText("Blank tab")).toBeVisible();
    await expect.element(dialog.getByText(/Waiting for the helper’s browser/)).toBeVisible();
    await expect
      .poll(() =>
        document
          .querySelector("[data-server-browser-surface]")
          ?.getAttribute("data-server-browser-surface"),
      )
      .toBe(tab.tabId);
    expect(events).toEqual([["read", ref]]);
    await dialog.getByRole("button", { name: "Open in helper thread" }).click();
    expect(events).toEqual([
      ["read", ref],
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

it("releases the viewer when covered and drops a replaced tab without reattaching", async () => {
  const { props, events } = browser();
  await using screen = await render(<SharedBrowserView {...props} />);
  await screen.getByRole("button", { name: "Open shared browser" }).click();
  const dialog = page.getByRole("dialog", { name: "Shared browser" });
  const surface = () => document.querySelector("[data-server-browser-surface]");
  await expect.poll(surface).not.toBeNull();
  const first = surface();
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  await expect.poll(() => surface() !== null && surface() !== first).toBe(true);
  const popup = dialog.element();
  popup.setAttribute("inert", "");
  await expect.poll(surface).toBeNull();
  popup.removeAttribute("inert");
  await expect.poll(surface).not.toBeNull();
  await screen.rerender(
    <SharedBrowserView {...props} state={{ ...preview, serverEpoch: "new" }} />,
  );
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.rerender(<SharedBrowserView {...props} />);
  await expect.element(dialog).not.toBeInTheDocument();
  expect(events).toEqual([
    ["read", ref],
    ["read", ref],
  ]);
});

it("rechecks the original ownership on reconnect, including after the last turn ends", async () => {
  const { props, source, events } = browser();
  await using screen = await render(<SharedBrowserView {...props} turnEnded />);
  await expect.element(screen.getByText(/The last helper turn ended/)).toBeVisible();
  await screen.getByRole("button", { name: "Open shared browser" }).click();
  const dialog = page.getByRole("dialog", { name: "Shared browser" });
  source.current = { ...preview, sessions: {} };
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(events).toEqual([
    ["read", ref],
    ["read", ref],
    ["warning", "This shared tab is no longer available."],
    ["refresh"],
  ]);
  await screen.rerender(<SharedBrowserView {...props} state={source.current} turnEnded />);
  await expect.element(screen.getByText(/Check its reply/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open helper thread" })).toBeVisible();
});

it("keeps the helper’s short IDs distinct across reordering of blank tabs from the same server", async () => {
  const { props, source } = browser();
  const serverEpoch = "8f8956e5-3d05-4800-9b07-5aa00b199038";
  const first = { ...tab, tabId: `tab_3_${serverEpoch}` };
  const second = { ...tab, tabId: `tab_1a_${serverEpoch}` };
  source.index = { ...index, serverEpoch };
  source.current = {
    ...preview,
    serverEpoch,
    sessions: { [first.tabId]: first, [second.tabId]: second },
  };
  await using screen = await render(
    <SharedBrowserView {...props} state={source.current} index={source.index} />,
  );
  const selected = screen.getByRole("button", { name: "Open tab_3 · Blank tab" });
  await expect.element(selected).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open tab_1a · Blank tab" }))
    .toBeVisible();
  source.current = {
    ...source.current,
    sessions: { [second.tabId]: second, [first.tabId]: first },
  };
  await screen.rerender(
    <SharedBrowserView {...props} state={source.current} index={source.index} />,
  );
  await selected.click();
  await expect
    .poll(() =>
      document
        .querySelector("[data-server-browser-surface]")
        ?.getAttribute("data-server-browser-surface"),
    )
    .toBe(first.tabId);
});

it("never guesses between eligible tabs, and keeps credentials and search parameters out of the viewer header", async () => {
  const { props, source } = browser();
  const another = {
    ...tab,
    tabId: "another-shared",
    automationOwner: [environmentId, "another-session", threadId].join("\u0000"),
    navStatus: {
      _tag: "Success",
      title: "Another",
      url: "https://name:secret@example.com/path?token=hidden",
    },
  } as const;
  source.current = { ...preview, sessions: { ...preview.sessions, [another.tabId]: another } };
  await using screen = await render(<SharedBrowserView {...props} state={source.current} />);
  await expect
    .element(screen.getByRole("button", { name: "Open shared browser" }))
    .not.toBeInTheDocument();
  await expect
    .element(
      screen.getByText(
        /Several shared tabs are open\. Choose the helper’s exact tab by its short ID/,
      ),
    )
    .toBeVisible();
  expect(screen.getByRole("status").element().textContent).not.toContain("Open the shared browser");
  await expect
    .element(screen.getByRole("button", { name: "Open tab 1 · Blank tab" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Open tab 2 · Another" }).click();
  const dialog = page.getByRole("dialog", { name: "Shared browser" });
  await expect.element(dialog.getByText("https://example.com")).toBeVisible();
  expect(dialog.element().textContent).not.toMatch(/secret|token=hidden/);
  await expect
    .poll(() =>
      document
        .querySelector("[data-server-browser-surface]")
        ?.getAttribute("data-server-browser-surface"),
    )
    .toBe(another.tabId);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(document.querySelector("[data-server-browser-surface]")).toBeNull();
});

it.each([false, true])(
  "offers a real refresh on a failed or empty list while withholding cached tabs (embedded %s)",
  async (embedded) => {
    const { props: initial, events } = browser();
    const props = { ...initial, embedded };
    await using screen = await render(<SharedBrowserView {...props} lookup="failed" />);
    await expect
      .element(screen.getByRole("button", { name: "Open shared browser" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText(/Couldn’t check the helper’s shared-view status/))
      .toBeVisible();
    if (!embedded) {
      await expect
        .element(screen.getByRole("button", { name: "Open helper thread" }))
        .toBeVisible();
    }
    await screen.getByRole("button", { name: "Retry" }).click();
    await screen.rerender(<SharedBrowserView {...props} state={{ ...preview, sessions: {} }} />);
    await expect.element(screen.getByText(/No shared tab is available/)).toBeVisible();
    await screen.getByRole("button", { name: "Check again" }).click();
    await screen.rerender(<SharedBrowserView {...props} lookup="loading" />);
    await expect
      .element(screen.getByRole("button", { name: "Open shared browser" }))
      .toBeDisabled();
    expect(events).toEqual([["refresh"], ["refresh"]]);
  },
);

it.each([
  { serverEpoch: "replacement", revision: 1 },
  { serverEpoch: "current", revision: 5 },
])(
  "withholds the previous mirror when the live list changes before a click ($serverEpoch, $revision)",
  async (fresh) => {
    const { props, events, source } = browser();
    await using screen = await render(<SharedBrowserView {...props} />);
    const open = screen.getByRole("button", { name: "Open shared browser" });
    source.index = fresh;
    await open.click();
    expect(events).toEqual([
      ["read", ref],
      ["warning", "This shared tab is no longer available."],
      ["refresh"],
    ]);
    await screen.rerender(<SharedBrowserView {...props} index={fresh} />);
    await expect.element(open).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    source.current = { ...preview, serverEpoch: fresh.serverEpoch, serverRevision: fresh.revision };
    await screen.rerender(<SharedBrowserView {...props} index={fresh} state={source.current} />);
    await expect.element(open).toBeVisible();
    await expect
      .element(page.getByRole("dialog", { name: "Shared browser" }))
      .not.toBeInTheDocument();
  },
);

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
      ["refresh"],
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

it.each([true, false])(
  "keeps the existing helper reachable without a viewer (offline %s)",
  async (offline) => {
    let opened = 0;
    await using screen = await render(
      <BrowserAccess allowed={false} available offline={offline} openHelper={() => opened++}>
        <UnexpectedSession />
      </BrowserAccess>,
    );
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(
        offline
          ? "Waiting for the helper’s machine to reconnect before checking its tabs."
          : "Open this Action on a device with browser access to the helper’s machine.",
      );
    await screen.getByRole("button", { name: "Open helper thread" }).click();
    expect(opened).toBe(1);
  },
);

it("keeps an expired request out of the helper session", async () => {
  const expired: Action = { ...action, status: "expired", resolution: null };
  expect(assistanceWorker(expired, [helper])).toBeNull();
  expect(assistanceWorker(action, [{ ...helper, launchedByEcho: false }])).toBeNull();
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
  await expect.element(screen.getByText(/Actions → By you/)).toBeVisible();
  await screen.rerender(<AssistanceNotice state={state} action={approved} />);
  await expect.element(screen.getByText(/expired before/)).toBeVisible();
  await expect.element(screen.getByText(/Actions → By you/)).not.toBeInTheDocument();
  actions.clear();
});
