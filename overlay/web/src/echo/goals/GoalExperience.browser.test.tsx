import "../../index.css";
import { emptyEchoState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  goalReview,
  type EnvironmentId,
  type Goal,
  type GoalCheck,
  type GoalCheckId,
  type GoalId,
  type IsoDateTime,
  type ProjectId,
  type Space,
  type SpaceId,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EchoContext, type EchoContextValue } from "../EchoProvider";
import { createOrbitLayoutStore } from "../stores/orbitLayoutStore";
import { GoalCompletion } from "./GoalCompletion";
import { GoalLoop } from "./GoalLoop";
import { describeGoalLoop } from "./GoalView.logic";
import { useGoalDraft } from "./useGoalDraft";
import { useGoalMutations } from "./useGoalMutations";
import { GoalChecks } from "./GoalChecks";
import { useGoalVisit } from "./goalVisits";
import { createCheckEditor, useCheckDrafts } from "./checkEditor";
import { buildCheckContext } from "./checkContext";
import { CheckDialogs } from "./CheckForms";

const host = "demo" as EnvironmentId;
const createdAt = "2026-09-11T00:00:00.000Z" as IsoDateTime;
const space: Space = {
  id: "docs" as SpaceId,
  name: "Docs",
  color: "#3377ee",
  status: "active",
  createdAt,
  updatedAt: createdAt,
  pinned: false,
  position: 0,
  description: "",
  icon: null,
  orchestratorThreadId: null,
};
const goal: Goal = {
  id: "guide" as GoalId,
  spaceId: space.id,
  title: "Prepare guide",
  dueAt: null,
  closeMode: "all_checks",
  status: "active",
  loopEnabled: true,
  loopSchedule: "*/45 * * * *",
  createdAt,
  achievedAt: null,
};
function fileCheck(id: string): GoalCheck {
  return {
    id: id as GoalCheckId,
    goalId: goal.id,
    text: id,
    position: 0,
    status: "active",
    decider: "human",
    verifierKind: "file_exists",
    verifierConfig: {
      kind: "file_exists",
      environmentId: host,
      projectId: "guide" as ProjectId,
      relativePath: id + ".md",
    },
    verifierApprovalDigest: null,
    expectedProof: null,
    met: false,
    heldOpen: false,
    proofKind: null,
    proofText: null,
    proofBy: null,
    proofAt: null,
    lastVerifiedAt: null,
    lastCommandResult: null,
  };
}

function context(mutate: EchoContextValue["mutate"]): EchoContextValue {
  return {
    state: {
      ...emptyEchoState(),
      status: "connected",
      hydrated: true,
      goals: new Map([[goal.id, goal]]),
      spaces: new Map([[space.id, space]]),
    },
    status: "connected",
    layout: createOrbitLayoutStore(host, new Set([space.id])),
    isInitialLoading: false,
    error: null,
    activeHostEnvironmentId: host,
    activeHostLabel: "Local",
    activeHostIsRemote: false,
    hostProbes: new Map(),
    localRole: "master",
    refreshHostProbes: vi.fn().mockResolvedValue(undefined),
    rpc: vi.fn(),
    mutate,
    refreshSnapshot: vi.fn().mockResolvedValue(undefined),
    retryConnection: vi.fn().mockResolvedValue(undefined),
  };
}

it("allows cancelling an override, blocks a stale confirmation and submits only the latest reviewed checks", async () => {
  const mutate = vi.fn().mockResolvedValue({ ...goal, status: "achieved" });
  const value = context(mutate);
  const component = (ctx: EchoContextValue) => (
    <EchoContext value={ctx}>
      <GoalCompletion goal={goal} />
    </EchoContext>
  );
  await using screen = await render(component(value));
  const open = screen.getByRole("button", { name: "Mark achieved anyway…" });
  await open.click();
  await expect
    .element(
      page.getByRole("alertdialog").getByText("There are no active checks.", { exact: false }),
    )
    .toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await open.click();
  const check = fileCheck("Examples");
  await screen.rerender(
    component({ ...value, state: { ...value.state, checks: new Map([[check.id, check]]) } }),
  );
  await expect
    .element(page.getByRole("alertdialog").getByText("Progress changed", { exact: false }))
    .toBeVisible();
  await page.getByRole("button", { name: "Review changes" }).click();
  expect(mutate).not.toHaveBeenCalled();
  await open.click();
  await expect
    .element(
      page.getByRole("alertdialog").getByText("One check will stay unmet.", { exact: false }),
    )
    .toBeVisible();
  await page.getByRole("button", { name: "Mark achieved", exact: true }).click();
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.goalsAchieve, {
    goalId: goal.id,
    expectedReview: goalReview(goal, [check]),
  });
});

function Schedule({ target = goal }: { readonly target?: Goal }) {
  const mutations = useGoalMutations();
  const draft = useGoalDraft(target.id, "schedule");
  return (
    <GoalLoop
      goal={target}
      loop={describeGoalLoop(target)}
      loopRuns={[]}
      draft={draft}
      mutations={mutations}
    />
  );
}

it("keeps a rejected custom schedule focused on return, refreshes before retry and supports explicit discard", async () => {
  const mutate = vi
    .fn()
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockResolvedValue({ ...goal, loopSchedule: "*/35 * * * *" });
  const value = context(mutate);
  const fixture = (
    <EchoContext value={value}>
      <Schedule />
    </EchoContext>
  );
  await using screen = await render(fixture);
  const input = screen.getByRole("textbox", { name: "Custom cron schedule" });
  await input.fill("*/35 * * * *");
  await screen.getByRole("button", { name: "Save schedule" }).click();
  await expect.element(screen.getByText(/Your draft is still here/)).toBeVisible();
  await expect.element(input).toHaveFocus();
  expect(value.refreshSnapshot).toHaveBeenCalledTimes(1);
  await screen.rerender(<div />);
  await screen.rerender(fixture);
  await expect.element(input).toHaveValue("*/35 * * * *");
  await expect.element(input).toHaveFocus();
  expect(mutate).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "Retry" }).click();
  expect(mutate).toHaveBeenCalledTimes(2);
  await expect.element(screen.getByRole("button", { name: "Save schedule" })).toBeDisabled();
  await input.fill("not a schedule");
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.element(input).toHaveValue(goal.loopSchedule!);
  expect(mutate).toHaveBeenCalledTimes(2);
});

it("submits a schedule once and reconciles a lost reply when the saved value arrives", async () => {
  let reject!: (error: Error) => void;
  const mutate = vi.fn(
    () =>
      new Promise<never>((_, fail) => {
        reject = fail;
      }),
  );
  const value = context(mutate);
  await using screen = await render(
    <EchoContext value={value}>
      <Schedule />
    </EchoContext>,
  );
  const input = screen.getByRole("textbox", { name: "Custom cron schedule" });
  await input.fill("*/35 * * * *");
  const button = screen
    .getByRole("button", { name: "Save schedule" })
    .element() as HTMLButtonElement;
  button.click();
  button.click();
  expect(mutate).toHaveBeenCalledTimes(1);
  reject(new Error("Response lost"));
  await expect.element(screen.getByText(/Your draft is still here/)).toBeVisible();
  await screen.rerender(
    <EchoContext value={value}>
      <Schedule target={{ ...goal, loopSchedule: "*/35 * * * *" }} />
    </EchoContext>,
  );
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("This schedule already matches the saved value.");
  await screen.getByRole("button", { name: "Done" }).click();
  expect(mutate).toHaveBeenCalledTimes(1);
});

function Checklist({
  value,
  target = goal,
}: {
  readonly value: EchoContextValue;
  readonly target?: Goal;
}) {
  const mutations = useGoalMutations();
  const visit = useGoalVisit(target.id, true);
  const checkContext = buildCheckContext(value.state, space.id, [], []);
  const editor = createCheckEditor(target, useCheckDrafts(target.id), checkContext, mutations);
  const checks = Array.from(value.state.checks.values())
    .filter((c) => c.goalId === target.id)
    .map((check) => ({ check, activity: "open" as const }));
  return (
    <>
      <GoalChecks
        goal={target}
        visit={visit}
        navigation={{ navigate: vi.fn(), openAction: vi.fn() }}
        context={checkContext}
        editor={editor}
        mutations={mutations}
        checks={checks}
        proposedChecks={[]}
      >
        {null}
      </GoalChecks>
      <CheckDialogs editor={editor} isPending={mutations.isPending} />
    </>
  );
}

function checklist(value: EchoContextValue, target = goal) {
  return (
    <EchoContext value={value}>
      <Checklist value={value} target={target} />
    </EchoContext>
  );
}

it("keeps batch results on a single retry, filters edited targets and explains a paused check", async () => {
  const checks = ["Examples", "Links", "Glossary"].map(fileCheck);
  const mutate = vi
    .fn()
    .mockResolvedValueOnce({
      ...checks[0],
      verification: { outcome: "passed", evidenceChanged: false },
    })
    .mockRejectedValueOnce(new Error("Lost connection"))
    .mockResolvedValueOnce({
      ...checks[1],
      verification: { outcome: "goal_paused", evidenceChanged: false },
    });
  const original = context(mutate);
  const value = {
    ...original,
    state: { ...original.state, checks: new Map(checks.map((check) => [check.id, check])) },
  };
  await using screen = await render(checklist(value));
  await screen.getByRole("button", { name: "Verify all" }).click();
  await expect.element(screen.getByText(/You still decide/u)).toBeVisible();
  await expect.element(screen.getByText(/Lost connection/u)).toBeVisible();
  await expect.element(screen.getByText(/Not attempted/u)).toBeVisible();
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(value.refreshSnapshot).toHaveBeenCalledTimes(1);
  const options = screen.getByRole("button", { name: 'Options for "Links"' });
  await options.click();
  await page.getByRole("menuitem", { name: "Verify now" }).click();
  await expect.element(screen.getByText("Skipped · Goal paused.")).toBeVisible();
  await expect.element(screen.getByText(/You still decide/u)).toBeVisible();
  const updated = new Map(value.state.checks);
  updated.set(checks[0]!.id, { ...checks[0]!, expectedProof: "Signed copy" });
  await screen.rerender(
    checklist(
      { ...value, state: { ...value.state, checks: updated } },
      { ...goal, status: "paused" },
    ),
  );
  expect(screen.container.textContent).not.toContain("You still decide");
  await expect.element(screen.getByRole("button", { name: "Verify all" })).toBeDisabled();
  await options.click();
  await expect
    .element(page.getByRole("menuitem", { name: /Verify now.*Goal paused/u }))
    .toHaveAttribute("aria-disabled", "true");
  expect(mutate).toHaveBeenCalledTimes(3);
});

it("isolates unfinished check drafts by Goal and restores them after a route remount", async () => {
  const value = context(vi.fn());
  const other = { ...goal, id: "different" as GoalId };
  await using screen = await render(checklist(value));
  const input = screen.getByRole("textbox", { name: "Add a check" });
  await input.fill("Review examples");
  await screen.rerender(checklist(value, other));
  await expect.element(input).toHaveValue("");
  await input.fill("Second draft");
  await screen.rerender(<div />);
  await screen.rerender(checklist(value));
  await expect.element(input).toHaveValue("Review examples");
  expect(value.mutate).not.toHaveBeenCalled();
});
