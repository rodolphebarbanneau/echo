import type { DemoClient } from "../../offline/client.ts";
import { demoRecords, type DemoSpace } from "../dataset.ts";
import { storyProject, type StoryFixture } from "./fixture.ts";

export type StoryWorkspace = Awaited<ReturnType<typeof prepareStory>>;

export async function prepareStory(
  { child }: StoryFixture,
  client: DemoClient,
  workspace: string,
  dueIn: (hours: number) => string,
  log: (message: string) => void,
) {
  const { rpc, mut } = client;
  const { space, board, rule, goal, check, met, ensureOrchestrators } = demoRecords(client);
  log("workspace, projects and spaces");
  await rpc("echo.workspace.update", { ...mut("workspace"), name: workspace, icon: null });

  const project = (name: string) => storyProject(child, name, name);
  const projects = {
    "loftline-viewport": await project("loftline-viewport"),
    "loftline-app": await project("loftline-app"),
    "kestrel-deploy": await project("kestrel-deploy"),
    "atlas-api": await project("atlas-api"),
    "northstar-billing": await project("northstar-billing"),
    "harbor-docs": await project("harbor-docs"),
    "studio-infra": await project("studio-infra"),
  };

  const storySpace = async (
    key: DemoSpace,
    icon: { readonly name: string; readonly color: string },
    description: string,
    members: ReadonlyArray<keyof typeof projects>,
  ) => {
    const spaceId = await space(key);
    await rpc("echo.spaces.update", {
      ...mut("space_identity"),
      spaceId,
      description,
      icon: { kind: "lucide", ...icon },
    });
    for (const member of members) {
      await rpc("echo.spaces.addMember", {
        ...mut("member"),
        spaceId,
        ...projects[member],
      });
    }
    await board(spaceId);
    return spaceId;
  };
  const spaces = {
    loftline: await storySpace(
      "loftline",
      { name: "box", color: "teal" },
      "The 3D scene editor. Release 2.4 ships the rebuilt renderer.",
      ["loftline-viewport", "loftline-app"],
    ),
    kestrel: await storySpace(
      "kestrel",
      { name: "rocket", color: "blue" },
      "Deploys and staged rollouts for every Northlight product.",
      ["kestrel-deploy", "studio-infra"],
    ),
    atlas: await storySpace(
      "atlas",
      { name: "server", color: "purple" },
      "The public API and its rate limiter.",
      ["atlas-api", "studio-infra"],
    ),
    northstar: await storySpace(
      "northstar",
      { name: "receipt", color: "orange" },
      "Billing, invoices and payment webhooks.",
      ["northstar-billing"],
    ),
    vesper: await storySpace(
      "vesper",
      { name: "moon", color: "amber" },
      "Offline sync research. Paused until 2.4 is out.",
      [],
    ),
    harbor: await storySpace(
      "harbor",
      { name: "book-open", color: "emerald" },
      "Guides, tutorials and release notes.",
      ["harbor-docs"],
    ),
  };

  log("policies and preferences");
  const policy = (spaceId: string, patch: Record<string, unknown>) =>
    rpc("echo.policy.update", { ...mut("policy"), spaceId, patch });
  await policy(spaces.loftline, {
    handleSmallThings: true,
    reviewEnabled: true,
    reviewMaxRounds: 2,
    landingMode: "ask",
    protectedBranches: ["main", "release/*"],
  });
  await policy(spaces.kestrel, { handleSmallThings: false, landingMode: "ask" });
  await policy(spaces.northstar, {
    handleSmallThings: false,
    reviewEnabled: true,
    reviewMaxRounds: 3,
  });
  await rule(
    spaces.loftline,
    "Run the renderer benchmark before proposing a merge to the viewport.",
  );
  await rule(
    spaces.kestrel,
    "Never start a production stage without a rollback drill from the same week.",
  );
  await rule(spaces.atlas, "Keep p99 latency under 85 ms on staging soak runs.");
  await rule(
    spaces.northstar,
    "Ask before changing anything that alters when a customer is charged.",
  );

  log("goals and checks");
  const goals = {
    release: await goal(spaces.loftline, "Ship Loftline 2.4 with the new renderer", {
      dueAt: dueIn(54),
    }),
    integrated: await goal(spaces.loftline, "Keep the viewport smooth on integrated GPUs", {
      dueAt: dueIn(240),
    }),
    rollout: await goal(spaces.kestrel, "Roll Loftline 2.4 out in stages", {
      dueAt: dueIn(30),
    }),
    capacity: await goal(spaces.atlas, "Hold 5,000 requests per second at launch", {
      dueAt: dueIn(78),
    }),
    webhooks: await goal(spaces.northstar, "Make invoice webhooks safe to replay", {
      dueAt: dueIn(126),
    }),
    sync: await goal(spaces.vesper, "Compress offline sync snapshots", { closeMode: "manual" }),
    onboarding: await goal(spaces.harbor, "Refresh onboarding for Loftline 2.4"),
  };
  const checks = {
    frameTime: await check(
      goals.release,
      "Mean frame time stays under 12 ms on the studio scene",
      "Benchmark table for 2.3 and the 2.4 candidate",
    ),
    allocations: await check(goals.release, "The viewport allocates nothing per frame"),
    rolloutApproved: await check(goals.release, "Staged rollout approved"),
    releaseNotes: await check(goals.release, "Release notes and plugin migration guide published"),
    shadowMaps: await check(goals.integrated, "Shadow maps hold 60 fps on integrated GPUs"),
    shaderCache: await check(goals.integrated, "Shader cache survives a GPU driver update"),
    planValidated: await check(goals.rollout, "Rollout plan validated in staging"),
    rollbackDrill: await check(goals.rollout, "Rollback drill completes in under 60 seconds"),
    rolloutSettings: await check(goals.rollout, "Production rollout settings confirmed"),
    firstStage: await check(goals.rollout, "The 10% stage holds for the whole soak window"),
    persisted: await check(goals.capacity, "Persisted queries synced from the web and iOS clients"),
    soak: await check(
      goals.capacity,
      "Rate limiter passes the 5,000 requests per second soak test",
    ),
    sunset: await check(goals.capacity, "Deprecated v2 aliases send Sunset headers"),
    replay: await check(goals.webhooks, "A replayed invoice event writes to the ledger once"),
    retries: await check(goals.webhooks, "Retry schedule for failed deliveries signed off"),
    zstd: await check(goals.sync, "Benchmark dictionary compression on 50 MB traces"),
    tutorial: await check(goals.onboarding, "First-scene tutorial uses the 2.4 viewport"),
    links: await check(goals.onboarding, "Every link in the guide resolves"),
  };
  await rpc("echo.goals.update", { ...mut("pause"), goalId: goals.sync, status: "paused" });
  await met(checks.persisted, "312 operations validated against schema 3.4.");
  await met(
    checks.shaderCache,
    "Cache keys now include the driver string. Verified across two driver versions.",
  );
  await ensureOrchestrators(Object.values(spaces));
  return { projects, spaces, goals, checks };
}
