import type { EnvironmentId, RunId, SpaceId, ThreadId, WorkerResult } from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ReportExtractionReview } from "./ReportExtractionReview";

const item = {
  id: "example",
  kind: "blocker",
  text: "Blocked by the rehearsal server.",
  extractionReview: { excerpt: "**Blocked by the rehearsal server.**" },
} as const;
const report: WorkerResult = {
  id: "report",
  spaceId: "space" as SpaceId,
  environmentId: "machine" as EnvironmentId,
  threadId: "thread" as ThreadId,
  runId: "run" as RunId,
  revision: 3,
  assignmentRevision: 7,
  title: "Rehearsal",
  completedAt: "2026-03-01T10:00:00.000Z",
  summary: "",
  handledAt: null,
  outcome: "completed",
  attempts: 1,
  truncated: false,
  items: [item],
  checkIds: [],
  changes: [],
  evidence: [],
  verification: [],
};
const options = { locale: false, router: false } as const;

it("shows the original excerpt, supports cancellation and confirms one current item with a reason", async () => {
  const dismiss = vi.fn().mockResolvedValue({ revision: 4 });
  const refresh = vi.fn();
  await using screen = await render(
    <ReportExtractionReview
      locale="en"
      report={report}
      item={item}
      focusItem={vi.fn()}
      dismiss={dismiss}
      refresh={refresh}
    />,
    options,
  );
  const open = screen.getByRole("button", { name: "Dismiss as extraction error" });
  await open.click();
  await expect.element(screen.getByText(item.extractionReview.excerpt)).toBeVisible();
  const confirm = screen.getByRole("button", { name: "Confirm extraction error" });
  const reason = screen.getByRole("textbox", { name: /Reason/ });
  await expect.element(confirm).toBeDisabled();
  await reason.fill("This text is a test case.");
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(dismiss).not.toHaveBeenCalled();
  await open.click();
  await expect.element(reason).toHaveValue("");
  await reason.fill("This was only a simulation.");
  await confirm.click();
  expect(dismiss).toHaveBeenCalledExactlyOnceWith({
    spaceId: report.spaceId,
    resultId: report.id,
    itemId: item.id,
    revision: report.revision,
    assignmentRevision: report.assignmentRevision,
    confirmed: true,
    reason: "This was only a simulation.",
  });
  expect(refresh).toHaveBeenCalledOnce();
});

it("directs the reviewer to the affected item without offering a dismissal", async () => {
  const focusItem = vi.fn();
  const dismiss = vi.fn();
  const dependent = {
    id: "real",
    text: "Déployer après vérification.",
    kind: "task",
    dependsOn: [item.id],
  } as const;
  await using screen = await render(
    <ReportExtractionReview
      locale="fr"
      report={{ ...report, items: [item, dependent] }}
      item={{ ...item, extractionReview: { ...item.extractionReview, blockedBy: "dependency" } }}
      focusItem={focusItem}
      dismiss={dismiss}
      refresh={vi.fn()}
    />,
    options,
  );
  await screen.getByRole("button", { name: "Vérifier l’extraction" }).click();
  await screen.getByRole("button", { name: /Prérequis de · Déployer/ }).click();
  expect(focusItem).toHaveBeenCalledExactlyOnceWith(dependent.id);
  expect(screen.getByRole("textbox").elements()).toHaveLength(0);
  expect(dismiss).not.toHaveBeenCalled();
});

it.each(["Refresh", "Cancel"])(
  "allows a retry on the current revision after a conflict and %s",
  async (action) => {
    const dismiss = vi.fn().mockRejectedValueOnce(new Error("conflict")).mockResolvedValue({});
    const refresh = vi.fn();
    const view = (revision: number) => (
      <ReportExtractionReview
        locale="en"
        report={{ ...report, revision }}
        item={item}
        focusItem={vi.fn()}
        dismiss={dismiss}
        refresh={refresh}
      />
    );
    await using screen = await render(view(3), options);
    const open = screen.getByRole("button", { name: "Dismiss as extraction error" });
    const confirm = screen.getByRole("button", { name: "Confirm extraction error" });
    const reason = screen.getByRole("textbox");
    const draft = "This is an example in a guide.";
    await open.click();
    await reason.fill(draft);
    await confirm.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await screen.getByRole("button", { name: action }).click();
    expect(refresh).toHaveBeenCalledTimes(action === "Refresh" ? 1 : 0);
    expect(dismiss).toHaveBeenCalledOnce();
    await screen.rerender(view(4));
    if (action === "Cancel") await open.click();
    await expect.element(reason).toBeEnabled();
    await expect.element(reason).toHaveValue(action === "Refresh" ? draft : "");
    await reason.fill("This blocker is only an example.");
    await confirm.click();
    expect(dismiss).toHaveBeenCalledTimes(2);
    expect(dismiss).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 4,
        itemId: item.id,
        reason: "This blocker is only an example.",
      }),
    );
  },
);
