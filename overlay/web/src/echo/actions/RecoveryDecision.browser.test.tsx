import "../../index.css";
import { emptyEchoState } from "@echo/client/sync";
import { ECHO_RPC_METHODS } from "@echo/contracts";
import type {
  Action,
  ActionId,
  EnvironmentId,
  Goal,
  GoalCheck,
  IsoDateTime,
  RecoveryPage,
  SpaceId,
  ThreadLink,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { getClientSettings, updateClientSettings } from "../t3";
import { ActionDecisionPanel } from "./ActionDecisionPanel";
import { useHostReportDecision } from "./ActionReportItems";
import {
  acceptsActionReply,
  actionDecision,
  canAskAboutAction,
  keyboardDefault,
} from "./ActionView.logic";
import { reportCommitFields } from "./reportItems";

const action: Action = {
  id: "recovery" as ActionId,
  spaceId: "team" as SpaceId,
  checkId: null,
  environmentId: null,
  threadId: null,
  source: "engine",
  sourceRef: null,
  dedupeKey: "worker-recovery:batch",
  kind: "failed",
  rank: 14,
  ask: "Review unfinished work?",
  summary: "",
  options: [
    { id: "retry", label: "Return for review" },
    { id: "dismiss", label: "Close without another review" },
  ],
  steps: [],
  recommendation: null,
  evidence: [],
  effect: null,
  payloadDigest: null,
  status: "open",
  snoozedUntil: null,
  resolvedBy: null,
  resolution: null,
  undo: null,
  createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
  resolvedAt: null,
};

function batch(version: string, titles: string[]): RecoveryPage {
  return {
    version,
    visibility: "same",
    reportCount: titles.length,
    itemCount: titles.length,
    unavailable: 0,
    status: "open",
    reports: titles.map((title) => ({
      key: title,
      title,
      summary: "",
      threadId: null,
      environmentId: "master" as EnvironmentId,
      items: ["Check " + title],
    })),
    next: null,
  };
}

function fixture() {
  const rpc = vi.fn();
  const submit = vi.fn().mockResolvedValue(true);
  const refreshSnapshot = vi.fn().mockResolvedValue(undefined);
  const state = emptyEchoState();
  const client = {
    state,
    activeHostEnvironmentId: "master" as EnvironmentId,
    status: "connected" as const,
    rpc,
    mutate: vi.fn(),
    refreshSnapshot,
  };
  function Detail({
    target = action,
    snapshot = state,
  }: {
    target?: Action;
    snapshot?: typeof state;
  }) {
    const reports = useHostReportDecision({ ...client, state: snapshot }, true, {
      action: target,
      disabled: false,
      submit,
    });
    return (
      <>
        {reports.controls}
        {target.status === "open" && (
          <ActionDecisionPanel
            action={target}
            disabled={reports.recoveryDisabled}
            onChoose={(id) => reports.onChoose(target, id)}
            onOpenThread={() => {}}
          />
        )}
      </>
    );
  }
  return { Detail, rpc, mutate: client.mutate, submit, refreshSnapshot };
}

function correctionPage(): RecoveryPage {
  const page = batch("pending", ["Training examples", "Navigation"]);
  return {
    ...page,
    itemCount: 4,
    reports: page.reports.map((report, index) => {
      const text = index ? "Review restart (7)" : "Simulated API outage.";
      return {
        ...report,
        correctionSource: { resultId: "result" + index, revision: 3, assignmentRevision: 7 },
        items: [text, "Check the actual deployment."],
        previews: [
          {
            itemId: "test",
            kind: "task",
            context: "possible_example",
            correction: {
              excerpt: text,
              proposedReason: "This is a fictional example.",
              prerequisites: [],
              dependents: [],
            },
          },
          {
            itemId: "live",
            kind: "blocker",
            context: "inferred",
            correction: {
              excerpt: "Check the actual deployment.",
              blockedBy: "dependency",
              prerequisites: [],
              dependents: ["Notify the team."],
            },
          },
        ],
      };
    }),
  };
}

it("reviews multiple reports together, protects live dependencies and submits only the checked corrections", async () => {
  const { Detail, rpc, mutate, submit } = fixture();
  rpc.mockResolvedValueOnce(correctionPage()).mockResolvedValue(batch("after", ["Remaining work"]));
  mutate.mockResolvedValue({ corrected: 2 });
  await using screen = await render(<Detail />);
  await expect.element(screen.getByText("Simulated API outage.")).toBeVisible();
  await expect.element(screen.getByText("Needed by · Notify the team.").first()).toBeVisible();
  expect(mutate).not.toHaveBeenCalled();
  await screen.getByRole("checkbox", { name: /Simulated API/ }).click();
  await expect.element(screen.getByRole("button", { name: "Return for review" })).toBeDisabled();
  await screen.getByRole("checkbox", { name: /Review restart/ }).click();
  await screen.getByRole("button", { name: "Confirm 2 corrections" }).click();
  await expect.element(screen.getByText("Check Remaining work")).toBeVisible();
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(mutate).toHaveBeenCalledWith(ECHO_RPC_METHODS.orchestratorDismissExtractions, {
    spaceId: action.spaceId,
    actionId: action.id,
    confirmed: true,
    recoveryVersion: "pending",
    items: [0, 1].map((index) => ({
      resultId: "result" + index,
      revision: 3,
      assignmentRevision: 7,
      itemId: "test",
      reason: "This is a fictional example.",
    })),
  });
  expect(submit).not.toHaveBeenCalled();
});

it("drops a stale correction selection and reveals changed items after a conflict", async () => {
  const { Detail, rpc, mutate, submit } = fixture();
  rpc.mockResolvedValueOnce(correctionPage()).mockResolvedValue(batch("next", ["Actual change"]));
  mutate.mockRejectedValue(new Error("conflict"));
  await using screen = await render(<Detail />);
  await screen.getByRole("checkbox", { name: /Review restart/ }).click();
  await screen.getByRole("button", { name: "Confirm 1 correction" }).click();
  await expect.element(screen.getByText("Check Actual change")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Confirm 1 correction" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "2 reports removed. 1 report added (“Actual change”). Review the list and choose again.",
    );
  expect(submit).not.toHaveBeenCalled();
});

it("shows French correction controls and a clear cancellation without posting a decision", async () => {
  const { Detail, rpc, mutate, submit } = fixture();
  const page = correctionPage();
  rpc.mockResolvedValue({
    ...page,
    reports: page.reports.map((report) => ({
      ...report,
      title: "Les exemples de la démonstration",
      summary: "Vérifiez les libellés de navigation dans ce rapport.",
      items: ["Relancer les éléments arrêtés", "Vérifier la publication du guide."],
      previews: report.previews?.map((preview) => ({
        ...preview,
        correction: {
          ...preview.correction!,
          excerpt: "Vérifier ce libellé de démonstration.",
          proposedReason: "Il s’agit d’un exemple fictif.",
        },
      })),
    })),
  });
  const previous = getClientSettings().language;
  try {
    await updateClientSettings({ language: "fr" });
    await using screen = await render(<Detail />);
    await screen
      .getByRole("checkbox", { name: /Erreur d’extraction/ })
      .first()
      .click();
    await expect
      .element(screen.getByRole("button", { name: "Confirmer 1 correction" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Annuler la sélection" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Demander un nouvel examen" }))
      .toBeEnabled();
    expect(mutate).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  } finally {
    await updateClientSettings({ language: previous });
  }
});

it("hides report text immediately when another device pauses the only linked Goal", async () => {
  const { Detail, rpc } = fixture();
  const goal = { id: "goal", spaceId: action.spaceId, title: "Guide", status: "active" } as Goal;
  const check = { id: "check", goalId: goal.id, text: "Preview", status: "active" } as GoalCheck;
  const link = { id: "link", checkId: check.id, role: "works_for", status: "linked" } as ThreadLink;
  const snapshot = {
    ...emptyEchoState(),
    goals: new Map([[goal.id, goal]]),
    checks: new Map([[check.id, check]]),
    links: new Map([[link.id, link]]),
  };
  rpc
    .mockResolvedValueOnce(batch("one", ["Guide"]))
    .mockImplementationOnce(() => new Promise(() => {}));
  await using screen = await render(<Detail snapshot={snapshot} />);
  await expect.element(screen.getByText("Check Guide")).toBeVisible();
  await screen.rerender(
    <Detail
      snapshot={{ ...snapshot, goals: new Map([[goal.id, { ...goal, title: "Renamed" }]]) }}
    />,
  );
  expect(rpc).toHaveBeenCalledOnce();
  await screen.rerender(
    <Detail
      snapshot={{ ...snapshot, goals: new Map([[goal.id, { ...goal, status: "paused" }]]) }}
    />,
  );
  await expect.element(screen.getByText("Check Guide")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Return for review" })).toBeDisabled();
  expect(rpc).toHaveBeenCalledTimes(2);
});

it("blocks a stale choice, describes a same-count replacement and requires another explicit choice", async () => {
  const { Detail, rpc, submit, refreshSnapshot } = fixture();
  rpc
    .mockResolvedValueOnce(batch("one", ["Guide", "Glossary"]))
    .mockResolvedValueOnce(batch("two", ["Guide", "Index"]));
  submit.mockResolvedValueOnce(false);
  await using screen = await render(<Detail />);
  await expect.element(screen.getByText("Check Glossary")).toBeVisible();
  await screen.getByRole("button", { name: "Return for review" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "1 report removed. 1 report added (“Index”). Review the list and choose again.",
    );
  await expect.element(screen.getByText("Check Index")).toBeVisible();
  await expect.element(screen.getByText("Check Glossary")).not.toBeInTheDocument();
  expect(submit).toHaveBeenCalledOnce();
  expect(refreshSnapshot).toHaveBeenCalledOnce();
  expect(reportCommitFields(action, submit.mock.calls[0]![2])).toEqual({ recoveryVersion: "one" });
  await screen.getByRole("button", { name: "Close without another review" }).click();
  expect(submit).toHaveBeenCalledTimes(2);
  expect(reportCommitFields(action, submit.mock.calls[1]![2])).toEqual({ recoveryVersion: "two" });
});

it("identifies a replacement beyond the first page after an answer conflict", async () => {
  const { Detail, rpc, submit } = fixture();
  const first = (version: string) => ({
    ...batch(version, ["Guide", "Mail", "Video", "Blog", "Brief"]),
    next: 5,
    reportCount: 6,
  });
  rpc
    .mockResolvedValueOnce(first("one"))
    .mockResolvedValueOnce({ ...batch("one", ["Glossary"]), reportCount: 6 })
    .mockResolvedValueOnce(first("two"))
    .mockResolvedValueOnce({ ...batch("two", ["Index"]), reportCount: 6 });
  submit.mockResolvedValueOnce(false);
  await using screen = await render(<Detail />);
  await screen.getByRole("button", { name: /Show more reports/ }).click();
  await expect.element(screen.getByText("Check Glossary")).toBeVisible();
  await screen.getByRole("button", { name: "Return for review" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "1 report removed. 1 report added (“Index”). Review the list and choose again.",
    );
  await expect.element(screen.getByText("Check Index")).toBeVisible();
  await expect.element(screen.getByText("Check Glossary")).not.toBeInTheDocument();
  expect(submit).toHaveBeenCalledOnce();
});

it("keeps the original option IDs and versions when a French review changes", async () => {
  const { Detail, rpc, submit } = fixture();
  rpc
    .mockResolvedValueOnce(batch("one", ["Guide", "Glossaire"]))
    .mockResolvedValueOnce(batch("two", ["Guide", "Index"]));
  submit.mockResolvedValueOnce(false);
  const previous = getClientSettings().language;
  try {
    await updateClientSettings({ language: "fr" });
    await using screen = await render(<Detail />);
    await expect.element(screen.getByText("Check Glossaire")).toBeVisible();
    await screen.getByRole("button", { name: "Demander un nouvel examen" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "1 rapport retiré. 1 rapport ajouté (« Index »). Vérifiez la liste et choisissez à nouveau.",
      );
    await expect.element(screen.getByText("Check Glossaire")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Clore sans nouvel examen" }).click();
    expect(
      submit.mock.calls.map(([, reply, commit]) => [reply.optionId, commit.recoveryVersion]),
    ).toEqual([
      ["retry", "one"],
      ["dismiss", "two"],
    ]);
  } finally {
    await updateClientSettings({ language: previous });
  }
});

it("shows all permitted origins and the saved scope without offering to repeat work", async () => {
  const { Detail, rpc, submit } = fixture();
  const scope = {
    ...batch("done", ["Guide"]),
    status: "resolved" as const,
    reportCount: 3,
    itemCount: 4,
    unavailable: 1,
    unavailableAtDecision: 1,
  };
  rpc
    .mockResolvedValueOnce({ ...scope, next: 1 })
    .mockResolvedValueOnce({ ...scope, reports: batch("done", ["Glossary"]).reports });
  await using screen = await render(
    <Detail target={{ ...action, status: "resolved", resolution: { optionId: "retry" } }} />,
  );
  await expect
    .element(screen.getByText(/Returned for review/))
    .toHaveTextContent("Returned for review · 3 reports · 4 items");
  await screen.getByRole("button", { name: /Show more reports/ }).click();
  await expect.element(screen.getByText("Check Glossary")).toBeVisible();
  await expect.element(screen.getByText("Check Guide")).toBeVisible();
  await expect.element(screen.getByText(/1 report unavailable at the time/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Return for review" }))
    .not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});

it("stops a delayed page from replacing a newer scope or exposing stale items", async () => {
  const { Detail, rpc } = fixture();
  rpc
    .mockResolvedValueOnce({ ...batch("one", ["Old"]), next: 1, reportCount: 2 })
    .mockResolvedValueOnce(batch("two", ["Incorrect page"]))
    .mockResolvedValueOnce(batch("two", ["Current"]));
  await using screen = await render(<Detail />);
  await screen.getByRole("button", { name: /Show more reports/ }).click();
  await expect.element(screen.getByText("Check Current")).toBeVisible();
  await expect.element(screen.getByText("Check Old")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Check Incorrect page")).not.toBeInTheDocument();
});

it("drops the previous page when a different origin becomes unavailable", async () => {
  const { Detail, rpc } = fixture();
  rpc
    .mockResolvedValueOnce({
      ...batch("one", ["Previous source"]),
      next: 1,
      reportCount: 3,
      unavailable: 1,
    })
    .mockResolvedValueOnce({
      ...batch("one", ["Later page"]),
      visibility: "new",
      reportCount: 3,
      unavailable: 1,
    })
    .mockResolvedValueOnce({
      ...batch("one", ["Current source"]),
      visibility: "new",
      reportCount: 3,
      unavailable: 1,
      next: 1,
    });
  await using screen = await render(<Detail />);
  await screen.getByRole("button", { name: /Show more reports/ }).click();
  await expect.element(screen.getByText("Check Current source")).toBeVisible();
  await expect.element(screen.getByText("Check Previous source")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Check Later page")).not.toBeInTheDocument();
});

it("requests current history when another reviewer already closed the request", async () => {
  const { Detail, rpc, refreshSnapshot, submit } = fixture();
  rpc.mockResolvedValue({ ...batch("answered", ["Guide"]), status: "resolved" });
  await using screen = await render(<Detail />);
  await expect.element(screen.getByText(/This request is now resolved/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Return for review" })).toBeDisabled();
  expect(refreshSnapshot).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it.each(["worker-recovery:batch", "route-recovery:route"])(
  "only explicit choices can answer %s",
  async (dedupeKey) => {
    const { Detail, rpc } = fixture();
    const target = { ...action, dedupeKey };
    rpc.mockResolvedValue(batch("one", ["Guide"]));
    expect(actionDecision(target)).toBe("recovery");
    expect(canAskAboutAction(target)).toBe(true);
    expect(keyboardDefault(target)).toBeNull();
    expect(acceptsActionReply(target, { note: "Please review first" })).toBe(false);
    expect(acceptsActionReply(target, { optionId: "retry", note: "stop" })).toBe(false);
    expect(acceptsActionReply(target, { optionId: "retry" })).toBe(true);
    expect(acceptsActionReply(target, { optionId: "dismiss" })).toBe(true);
    await using screen = await render(<Detail target={target} />);
    await expect.element(screen.getByRole("button", { name: "Return for review" })).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Close without another review" }))
      .toBeEnabled();
    await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
  },
);

it("shows established item/report counts and honest close vs review consequences in EN and FR", async () => {
  const { Detail, rpc } = fixture();
  const pageWithFourItems: RecoveryPage = {
    version: "v-open",
    visibility: "same",
    status: "open",
    reportCount: 2,
    itemCount: 4,
    unavailable: 0,
    reports: [
      {
        key: "r1",
        title: "Release notes",
        summary: "",
        environmentId: "master" as EnvironmentId,
        threadId: null,
        items: ["Verify changelog", "Check download link"],
      },
      {
        key: "r2",
        title: "Docs update",
        summary: "",
        environmentId: "master" as EnvironmentId,
        threadId: null,
        items: ["Update setup steps", "Confirm screenshot"],
      },
    ],
    next: null,
  };
  rpc.mockResolvedValue(pageWithFourItems);
  await using screen = await render(<Detail />);
  await expect.element(screen.getByText("4 items from 2 reports still need review")).toBeVisible();
  await expect.element(screen.getByText(/cannot be reopened/i).first()).toBeVisible();
  await expect
    .element(screen.getByText(/without marking work complete, stopping running workers/i))
    .toBeVisible();

  const previous = getClientSettings().language;
  try {
    await updateClientSettings({ language: "fr" });
    const frPage: RecoveryPage = {
      ...pageWithFourItems,
      reports: [
        {
          key: "r1",
          title: "Notes de version",
          summary: "",
          environmentId: "master" as EnvironmentId,
          threadId: null,
          items: ["Vérifier le journal des changements", "Contrôler le lien de téléchargement"],
        },
        {
          key: "r2",
          title: "Mise à jour de la documentation",
          summary: "",
          environmentId: "master" as EnvironmentId,
          threadId: null,
          items: ["Mettre à jour la procédure", "Confirmer la capture"],
        },
      ],
    };
    rpc.mockResolvedValue(frPage);
    await screen.rerender(<Detail target={{ ...action, id: "recovery-fr" as ActionId }} />);
    await expect
      .element(screen.getByText("4 éléments de 2 rapports restent à vérifier"))
      .toBeVisible();
    await expect.element(screen.getByText(/ne pourra pas être rouverte/i)).toBeVisible();
  } finally {
    await updateClientSettings({ language: previous });
  }
});

it("explains closed recovery consequences and older records without a saved report list in EN and FR", async () => {
  const { Detail, rpc } = fixture();
  const closedPage: RecoveryPage = {
    ...batch("closed", ["Guide"]),
    status: "resolved",
    reportCount: 1,
    itemCount: 2,
  };
  rpc.mockResolvedValueOnce(closedPage);
  await using screen = await render(
    <Detail
      target={{
        ...action,
        id: "closed-en" as ActionId,
        status: "resolved",
        resolution: { optionId: "dismiss", locale: "en" },
      }}
    />,
  );
  await expect
    .element(screen.getByText(/Closed without another review · 1 report · 2 items/))
    .toBeVisible();
  await expect
    .element(screen.getByText(/removed from the pending review queue.*cannot be reopened/i))
    .toBeVisible();

  const olderEmpty: RecoveryPage = {
    version: "legacy",
    visibility: "same",
    status: "resolved",
    reportCount: 0,
    itemCount: 0,
    unavailable: 0,
    reports: [],
    next: null,
  };
  rpc.mockResolvedValueOnce(olderEmpty);
  await screen.rerender(
    <Detail
      target={{
        ...action,
        id: "legacy-empty-en" as ActionId,
        status: "resolved",
        resolution: { optionId: "dismiss" },
      }}
    />,
  );
  await expect.element(screen.getByText("Closed without another review")).toBeVisible();
  await expect
    .element(screen.getByText(/no recorded list of reports, so reliable details/i))
    .toBeVisible();

  const previous = getClientSettings().language;
  try {
    await updateClientSettings({ language: "fr" });
    rpc.mockResolvedValueOnce(olderEmpty);
    await screen.rerender(
      <Detail
        target={{
          ...action,
          id: "legacy-empty-fr" as ActionId,
          status: "resolved",
          resolution: { optionId: "dismiss" },
        }}
      />,
    );
    await expect.element(screen.getByText("Demande close sans nouvel examen")).toBeVisible();
    await expect.element(screen.getByText(/ne conserve aucune liste de rapports/i)).toBeVisible();
  } finally {
    await updateClientSettings({ language: previous });
  }
});
