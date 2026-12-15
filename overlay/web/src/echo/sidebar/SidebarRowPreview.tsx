import { seededPreviewRandom } from "@t3tools/client-runtime/thread-row-preview-threads";
import { cn, useGT } from "../t3";
import { shortAge } from "../components/EchoBrand";
import type { PreviewProps } from "./cardEditor";
import type { RowKind } from "./layout";
import { SpaceOrchestratorStatus } from "./SpaceOrchestratorStatus";
import {
  ACTION_CARD,
  ACTIVE_ROW,
  IDLE_ROW,
  ROW,
  ActionFields,
  GoalFields,
  OrchestratorFields,
  SpaceFields,
} from "./SidebarFields";

const spaces = [
  { name: "Studio", color: "#8465e0", icon: null, pinned: true },
  { name: "Echo", color: "#377dfb", icon: null, pinned: false },
  { name: "Atlas", color: "#10b981", icon: null, pinned: false },
  { name: "Documentation & support", color: "#f0603c", icon: null, pinned: false },
  { name: "Harbor", color: "#f59e0b", icon: null, pinned: false },
] as const;

const samples = [
  {
    kind: "approval",
    orchestratorStatus: "working",
    status: "active",
    closeMode: "all_checks",
    pending: 2,
    total: 5,
    met: 3,
    working: 1,
    goals: 1,
  },
  {
    kind: "input",
    orchestratorStatus: null,
    status: "paused",
    closeMode: "manual",
    pending: 0,
    total: 4,
    met: 1,
    working: 0,
    goals: 0,
  },
  {
    kind: "failed",
    orchestratorStatus: "input",
    status: "active",
    closeMode: "standing",
    pending: 1,
    total: 0,
    met: 0,
    working: 2,
    goals: 3,
  },
  {
    kind: "review",
    orchestratorStatus: null,
    status: "active",
    closeMode: "manual",
    pending: 0,
    total: 3,
    met: 2,
    working: 0,
    goals: 1,
  },
  {
    kind: "input",
    orchestratorStatus: "done",
    status: "achieved",
    closeMode: "all_checks",
    pending: 0,
    total: 6,
    met: 6,
    working: 0,
    goals: 0,
  },
] as const;

function previewRows(seed: number | null) {
  const random = seed === null ? null : seededPreviewRandom(seed);
  return samples
    .map((sample, index) => ({
      ...sample,
      index,
      position: random ? random() : index,
      minutes: random ? 1 + Math.floor(random() * 500) : [2, 18, 40, 75, 120][index]!,
      identity: random ? Math.floor(random() * spaces.length) : index,
    }))
    .sort((a, b) => a.position - b.position);
}

export function SidebarRowPreview({
  kind,
  layout,
  seed,
  selectedId,
  now,
  inside,
}: PreviewProps & { readonly kind: RowKind }) {
  const gt = useGT();
  const titles = [
    gt`Ship the redesigned project dashboard`,
    gt`Refresh the brand guidelines`,
    gt`Keep checkout reliable`,
    gt`Review feedback from the private beta`,
    gt`Publish the migration guide`,
  ];
  const questions = [
    gt`Publish the new dashboard to production?`,
    gt`Which wordmark should we use?`,
    gt`Retry the failed checkout test on a clean machine?`,
    gt`Review the updated onboarding flow`,
    gt`Where should the guide live?`,
  ];
  const workers = [
    gt`Release checklist`,
    undefined,
    gt`Checkout tests`,
    gt`First-run experience`,
    gt`Help center`,
  ];
  return previewRows(seed).map((sample) => {
    const { index, goals, working, minutes, identity } = sample;
    const id = kind + index;
    const date = new Date(now - minutes * 60_000).toISOString();
    const dueAt =
      index === 1
        ? null
        : new Date(now + (index === 2 ? -1 : index + 1) * 86_400_000).toISOString();
    const goal = {
      title: titles[index]!,
      status: sample.status,
      closeMode: sample.closeMode,
      loopEnabled: index === 3,
      dueAt,
    };
    const space = spaces[kind === "spaceRow" ? index : identity]!;
    const status = sample.orchestratorStatus && (
      <SpaceOrchestratorStatus status={sample.orchestratorStatus} />
    );
    return (
      <li key={id} data-thread-item={id} data-preview-kind={kind} className="min-w-0 py-0.5">
        <button
          type="button"
          className={cn(
            ROW,
            (kind === "spaceRow" || kind === "orchestratorRow") &&
              "px-(--sidebar-row-content-inset)",
            kind === "actionRow" && ACTION_CARD,
            selectedId === id ? ACTIVE_ROW : kind !== "actionRow" && IDLE_ROW,
          )}
        >
          {kind === "orchestratorRow" ? (
            <OrchestratorFields
              layout={layout}
              space={inside ? space : null}
              status={status}
              pending={sample.pending}
              goals={goals}
              working={working}
              updatedAt={date}
              now={now}
            />
          ) : kind === "spaceRow" ? (
            <SpaceFields
              layout={layout}
              orchestratorStatus={status}
              previewImage={index === 1 ? "/echo-app-icon.svg" : undefined}
              summary={{
                ...sample,
                openGoals: goals + Number(sample.status === "paused"),
                space,
                latest: date,
                leadGoal: goals === 1 ? titles[index]! : null,
                projects: index === 1 ? [] : ["Web", "API"].slice(0, working + 1),
                activity: {
                  working,
                  ask: sample.pending,
                  idle: Number(!working),
                  failed: Number(index === 2),
                  waiting: 0,
                  landed: Number(index === 4),
                },
              }}
            />
          ) : kind === "actionRow" ? (
            <ActionFields
              layout={layout}
              action={{ ask: questions[index]!, kind: sample.kind, rank: index === 2 ? 1 : 50 }}
              space={space}
              scoped={inside}
              thread={workers[index]}
              goal={goal}
              age={shortAge(date, now)}
            />
          ) : (
            <GoalFields
              layout={layout}
              progress={sample}
              goal={goal}
              qualifier={inside ? null : space.name}
            />
          )}
        </button>
      </li>
    );
  });
}
