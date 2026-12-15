import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectIconOverride } from "@t3tools/contracts";
import { fixtureBearer, type launchFixture } from "../offline/provider.ts";
import type { DemoClient } from "../offline/client.ts";
import { REPO_ROOT } from "../shared/paths.ts";

interface SpaceDefaults {
  readonly name: string;
  readonly color: string;
  readonly icon: ProjectIconOverride | `${string}.png`;
}

const SPACES = {
  loftline: { name: "Loftline", color: "#2dd4bf", icon: "loftline.png" },
  kestrel: {
    name: "Kestrel",
    color: "#3d7bff",
    icon: { kind: "lucide", name: "rocket", color: "blue" },
  },
  atlas: {
    name: "Atlas API",
    color: "#a855f7",
    icon: { kind: "monogram", text: "AT", color: "purple" },
  },
  northstar: { name: "Northstar", color: "#f97316", icon: "northstar.png" },
  vesper: {
    name: "Vesper",
    color: "#f59e0b",
    icon: { kind: "lucide", name: "moon", color: "amber" },
  },
  harbor: {
    name: "Harbor Docs",
    color: "#10b981",
    icon: { kind: "monogram", text: "HD", color: "emerald" },
  },
} satisfies Record<string, SpaceDefaults>;

export type DemoSpace = keyof typeof SPACES;
type Ident = { readonly id: string };

export function orchestratorLease(fixture: ReturnType<typeof launchFixture>, spaceId: string) {
  return fixtureBearer(fixture.child, join(fixture.home, "echo", "orchestrators", spaceId));
}

export interface CreatedAction {
  readonly actionId?: string;
  readonly id?: string;
}

export function createdActionId(action: CreatedAction): string {
  const id = action.actionId ?? action.id;
  if (!id) throw new Error("The Orchestrator did not create an Action.");
  return id;
}

/** Both scenarios use real mutations. Keep their defaults in one place. */
export function demoRecords({ mut, rpc }: DemoClient) {
  const space = async (key: DemoSpace, description = "") => {
    const { name, color, icon } = SPACES[key];
    const { id: spaceId } = await rpc<Ident>("echo.spaces.create", {
      ...mut("space"),
      name,
      color,
      description,
    });
    if (typeof icon === "string") {
      const pngBase64 = await readFile(join(REPO_ROOT, "assets", "demo", icon), "base64");
      await rpc("echo.spaces.setImage", { ...mut("space_image"), spaceId, pngBase64 });
    } else {
      await rpc("echo.spaces.update", { ...mut("space_icon"), spaceId, icon });
    }
    return spaceId;
  };
  const board = (spaceId: string) =>
    rpc("echo.boards.initialize", { ...mut("board"), spaceId, template: "default" });
  const rule = (spaceId: string, text: string) =>
    rpc("echo.rules.create", { ...mut("rule"), spaceId, text });
  const goal = (
    spaceId: string,
    title: string,
    extra: {
      readonly dueAt?: string;
      readonly closeMode?: "manual" | "all_checks";
      readonly loopEnabled?: boolean;
      readonly loopSchedule?: string;
    } = {},
  ) =>
    rpc<Ident>("echo.goals.create", {
      ...mut("goal"),
      spaceId,
      title,
      closeMode: "all_checks",
      loopEnabled: false,
      ...extra,
    }).then((created) => created.id);
  const check = (goalId: string, text: string, expectedProof?: string) =>
    rpc<Ident>("echo.checks.create", {
      ...mut("check"),
      goalId,
      text,
      decider: "human",
      ...(expectedProof ? { expectedProof } : {}),
    }).then((created) => created.id);
  const met = (checkId: string, proofText: string) =>
    rpc("echo.checks.markMet", { ...mut("met"), checkId, proofText });
  const ensureOrchestrators = async (spaceIds: readonly string[]) => {
    for (const spaceId of [null, ...spaceIds]) {
      await rpc("echo.orchestrator.ensureThread", { ...mut("orchestrator"), spaceId });
    }
  };
  return { space, board, rule, goal, check, met, ensureOrchestrators };
}

/** A root board, a Loftline release board and a widget. Only the story customizes the source. */
export async function seedBoards(
  { mut, rpc }: DemoClient,
  loftlineId: string,
  options: {
    readonly slug: string;
    readonly title: string;
    readonly description: string;
    readonly source?: string;
    readonly device: string;
  },
) {
  const root = await rpc<Ident>("echo.boards.create", {
    ...mut("board"),
    spaceId: null,
    slug: options.slug,
    title: options.title,
  });
  await rpc("echo.boards.create", {
    ...mut("board"),
    spaceId: loftlineId,
    slug: "releases",
    title: "Releases",
  });
  const slug = "release-readiness";
  const widget = await rpc<Ident>("echo.widgets.create", {
    ...mut("widget"),
    slug,
    title: "Release readiness",
    description: options.description,
    template: "status",
    defaultSize: "l",
  });
  if (options.source) {
    const files = await rpc<Record<string, string>>("echo.widgets.readFiles", { slug });
    await rpc("echo.widgets.saveFiles", {
      ...mut("widget"),
      slug,
      files: { ...files, "index.ts": options.source },
      commitMessage: "Show release gates by Space",
    });
    const checked = await rpc<{ ok: boolean; errors: readonly unknown[] }>("echo.widgets.check", {
      slug,
    });
    if (!checked.ok)
      throw new Error("The story widget failed its checks: " + JSON.stringify(checked.errors));
  }
  await rpc("echo.widgets.refresh", { ...mut("widget"), widgetId: widget.id, size: "l" });
  await rpc("echo.boards.placeWidget", {
    ...mut("widget"),
    boardId: root.id,
    widgetId: widget.id,
    size: "l",
  });
  await rpc("echo.fleet.enrolDevice", { ...mut("device"), label: options.device });
}
