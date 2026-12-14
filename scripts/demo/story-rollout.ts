// Only automated wakes in the offline studio can ask the simulated Orchestrator to
// use its own session. The packet identifies a record. MCP supplies the decision.
import type { DemoClient } from "./client.ts";
import { ROLLOUT_ASK, SETTINGS_ASK, WORKERS } from "./story-script.ts";

const stages = {
  Loftline: {
    ask: ROLLOUT_ASK,
    project: "loftline-viewport",
    check: "Staged rollout approved",
    worker: WORKERS.rehearsal,
  },
  Kestrel: {
    ask: SETTINGS_ASK,
    project: "kestrel-deploy",
    check: "Production rollout settings confirmed",
    worker: WORKERS.guardrails,
  },
};

export function rolloutWake(text: string) {
  const match =
    /^# Wake (?:Packet|Update)\r?\nScope: (Loftline|Kestrel) \(([\w-]+)\)\r?\nReason: <UNTRUSTED_WORKER_OUTPUT source="wake context">\r?\n([^\r\n]+)/u.exec(
      text,
    );
  if (!match) return;
  const [, name, spaceId, reason] = match;
  if ((name !== "Loftline" && name !== "Kestrel") || !spaceId || !reason) return;
  const stage = stages[name];
  const choice = name === "Loftline" ? "start" : "written answer";
  const actionId = [
    ...reason.matchAll(
      /(?:^|; )Action \[([\w-]+)\] resolved by user\.[^;]*Choice: (start|written answer)\./gu,
    ),
  ].find((match) => match[2] === choice)?.[1];
  const results = /^Worker result IDs: ([\w, -]+)$/mu.exec(text)?.[1]?.split(", ") ?? [];
  if (
    !actionId &&
    !(
      results.length &&
      (text.includes(stage.worker.report.summary) || reason.includes("Account for remaining items"))
    )
  )
    return;
  return { name, spaceId, stage, actionId, results };
}

export type RolloutWake = NonNullable<ReturnType<typeof rolloutWake>>;
interface Decision {
  id: string;
  spaceId: string;
  checkId: string;
  ask: string;
  status: string;
  source: string;
  resolvedBy: string;
  resolution?: { optionId?: string; answers?: Record<string, string> };
}

interface ResultEntry {
  section: string;
  summary?: string;
  analysis?: string;
  outcome?: string;
  resultId?: string;
  environmentId?: string;
  title?: string;
  text?: string;
  projectId?: string;
  handledAt?: string;
  id?: string;
  disposition?: { kind: string };
}

export async function continueRollout(
  wake: RolloutWake,
  project: { environmentId: string; projectId: string },
  mcp: DemoClient["mcp"],
  authorization: string,
) {
  const { actionId, stage, spaceId, name } = wake;
  const { worker } = stage;
  let reply: string | undefined;
  if (actionId) {
    const { action } = await mcp<{ action: Decision }>(authorization, "echo_read_action", {
      actionId,
      includeEvidence: false,
    });
    const answer = action.resolution;
    const approved =
      name === "Loftline"
        ? answer?.optionId === "start"
        : answer?.answers?.share &&
          answer.answers.soak &&
          (answer.answers.promote === "yes" || answer.answers.promote === "no");
    if (
      approved &&
      action.id === actionId &&
      action.spaceId === spaceId &&
      action.ask === stage.ask &&
      action.source === "orchestrator" &&
      action.status === "resolved" &&
      action.resolvedBy === "user"
    ) {
      const context = await mcp<{
        checks: { id: string; text: string; goalId: string; status: string }[];
        goals: { id: string; status: string }[];
      }>(authorization, "echo_get_context", { sections: ["goals", "checks"] });
      const check = context.checks.find(
        (c) => c.id === action.checkId && c.status === "active" && c.text === stage.check,
      );
      if (check && context.goals.some((g) => g.id === check.goalId && g.status === "active")) {
        const { outcome } = await mcp<{ outcome: string }>(authorization, "echo_launch_thread", {
          ...project,
          checkId: check.id,
          purpose: "work",
          title: worker.title,
          prompt: worker.prompt,
          idempotencyKey: "story-rollout-" + actionId,
        });
        reply =
          outcome === "needs_approval"
            ? "Approve “" +
              worker.title +
              "” in Actions to run the offline check. No traffic has changed."
            : outcome === "executed" || outcome === "queued"
              ? "I requested “" +
                worker.title +
                "” from a simulated worker. This offline rehearsal leaves production traffic unchanged."
              : "I could not confirm the simulated worker started. Check the worker request before retrying.";
      }
    }
  }

  // Account only for our own completed, fully analysed sample. The engine links
  // its question to the check and keeps the decision open for the person.
  for (const resultId of wake.results) {
    const page = await mcp<{ content: string; revision: number; truncated: boolean }>(
      authorization,
      "echo_read_worker_result",
      { resultId, sections: ["items"] },
    );
    const body =
      /^<UNTRUSTED_WORKER_OUTPUT source="worker report">\n(.+)\n<\/UNTRUSTED_WORKER_OUTPUT>$/u.exec(
        page.content,
      )?.[1];
    if (!body || page.truncated) continue;
    const entries: ResultEntry[] = JSON.parse(body);
    const header = entries.find((e) => e.section === "summary");
    if (
      !header ||
      header.resultId !== resultId ||
      header.handledAt ||
      header.outcome !== "completed" ||
      header.environmentId !== project.environmentId ||
      header.projectId !== project.projectId ||
      header.title !== worker.title ||
      header.summary !== worker.report.summary ||
      !["complete", "not_required"].includes(header.analysis ?? "") ||
      !entries.some(
        (e) =>
          e.section === "decisions" &&
          e.text === worker.report.decisions[0].question &&
          e.disposition?.kind === "action",
      )
    )
      continue;
    for (const item of entries
      .filter((e) => e.section === "review" && !e.disposition)
      .sort((a, b) => Number(a.id === "review") - Number(b.id === "review"))) {
      await mcp(authorization, "echo_account_item", {
        resultId,
        revision: page.revision,
        itemId: item.id,
        outcome: "handled",
        reason:
          "Read the simulated result. The worker’s question is linked to an Action for the person.",
      });
    }
    reply =
      worker.report.summary + " " + worker.report.decisions[0].question + " Choose in Actions.";
  }
  return reply;
}
