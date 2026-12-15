// oxlint-disable effecttsgo/node-builtin-import -- Isolated temporary widget repositories require synchronous filesystem setup and cleanup.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  WIDGET_LIMITS,
  type BoardId,
  type WidgetManifest,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis } from "../time.ts";
import { WidgetRepository } from "./WidgetRepository.ts";
import { WidgetRunner } from "./WidgetRunner.ts";
import type {
  WidgetExecutionRequest,
  WidgetExecutionResult,
  WidgetHostBridge,
  WidgetSandbox,
} from "./WidgetSandbox.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const BRIDGE: WidgetHostBridge = {
  readEchoState: async () => ({}),
  readT3State: async () => ({ threads: [] }),
};

function makeWidgetFiles(slug: WidgetSlug, refreshSeconds = 60): Record<string, string> {
  const manifest: WidgetManifest = {
    schemaVersion: 1,
    id: slug,
    title: `Widget ${slug}`,
    icon: "activity",
    sizes: ["l"],
    defaultSize: "l",
    refreshSeconds,
    capabilities: { echoRead: true },
  };
  return {
    "widget.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk";
export default defineWidget({
  async read() { return { ok: true }; },
  render() { return ui.empty("ok"); },
});
`,
  };
}

function makeFixture(
  runImpl: (request: WidgetExecutionRequest) => Promise<WidgetExecutionResult>,
  widgetCount = 6,
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-wrunner-"));
  const db = new OrchestrationDatabase(":memory:");
  const store = new OrchestrationStore(db, new ChangeFeed());
  const repo = new WidgetRepository(dir);
  const sandbox: WidgetSandbox = {
    run: (request) => runImpl(request as WidgetExecutionRequest),
  };
  const runner = new WidgetRunner(store, repo, sandbox, BRIDGE);
  cleanups.push(() => {
    runner.stopRefreshScheduler(true);
    db.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });

  const widgets: Array<WidgetRecord> = [];
  for (let i = 1; i <= widgetCount; i++) {
    const slug = `sched-w-${i}` as WidgetSlug;
    const record = runner.saveWidgetFiles({
      actor: "user:test",
      slug,
      files: makeWidgetFiles(slug),
      commitMessage: `Add ${slug}`,
    });
    store.boards.placeBoardWidget("user:test", "board_root_default" as BoardId, record.id, "l");
    widgets.push(record);
  }
  return { store, runner, widgets };
}

function okResult(label: string): WidgetExecutionResult {
  return {
    data: { label },
    tree: { type: "empty", message: label },
    durationMs: 5,
  };
}

describe("WidgetRunner scheduled pause and stop controls", () => {
  it("skips runScheduledRefreshes immediately when automation is paused", async () => {
    const started: Array<string> = [];
    const { store, runner } = makeFixture(async (req) => {
      started.push(req.slug);
      return okResult(req.slug);
    }, 2);

    store.setAutomationPause("user", "pause_0");
    expect(await runner.runScheduledRefreshes()).toBe(0);
    expect(started).toEqual([]);
    expect(store.getSnapshot().widgetSnapshots).toHaveLength(0);
  });

  it("gates queued scheduled refreshes on pause while allowing active ones to finish", async () => {
    const pending = new Map<
      string,
      ReturnType<typeof Promise.withResolvers<WidgetExecutionResult>>
    >();
    const started: Array<string> = [];
    const signals = new Map<string, AbortSignal | undefined>();

    const { store, runner, widgets } = makeFixture((req) => {
      started.push(req.slug);
      signals.set(req.slug, req.signal);
      const deferred = Promise.withResolvers<WidgetExecutionResult>();
      pending.set(req.slug, deferred);
      return deferred.promise;
    }, 6);

    const runPromise = runner.runScheduledRefreshes();
    await expect.poll(() => started.length).toBe(WIDGET_LIMITS.maxConcurrentRefreshes);
    expect(started).toEqual(["sched-w-1", "sched-w-2", "sched-w-3", "sched-w-4"]);

    // Pause holds queued widgets (5 & 6) without aborting active ones (1..4).
    store.setAutomationPause("user", "pause_1");
    runner.stopRefreshScheduler(false);
    for (const slug of started) {
      expect(signals.get(slug)?.aborted).toBe(false);
    }

    // Active widgets finish and save their snapshots; queued widgets must NOT start.
    for (const slug of started) {
      pending.get(slug)!.resolve(okResult(`fresh-${slug}`));
    }
    expect(await runPromise).toBe(WIDGET_LIMITS.maxConcurrentRefreshes);
    expect(started).toEqual(["sched-w-1", "sched-w-2", "sched-w-3", "sched-w-4"]);

    const snapshotsAfterPause = store.getSnapshot().widgetSnapshots;
    expect(snapshotsAfterPause).toHaveLength(4);
    expect(snapshotsAfterPause.every((s) => s.error === null)).toBe(true);
    expect(snapshotsAfterPause.some((s) => s.widgetId === widgets[4]!.id)).toBe(false);
    expect(snapshotsAfterPause.some((s) => s.widgetId === widgets[5]!.id)).toBe(false);

    // Resume runs the 2 remaining due widgets (5 & 6).
    store.setAutomationPause("user", null);
    const resumePromise = runner.runScheduledRefreshes();
    await expect.poll(() => started.length).toBe(6);
    expect(started.slice(4)).toEqual(["sched-w-5", "sched-w-6"]);
    pending.get("sched-w-5")!.resolve(okResult("fresh-sched-w-5"));
    pending.get("sched-w-6")!.resolve(okResult("fresh-sched-w-6"));
    expect(await resumePromise).toBe(2);
    expect(store.getSnapshot().widgetSnapshots).toHaveLength(6);
  });

  it("gates queued scheduled refreshes when automationPause is set even before stopRefreshScheduler is called", async () => {
    const pending = new Map<
      string,
      ReturnType<typeof Promise.withResolvers<WidgetExecutionResult>>
    >();
    const started: Array<string> = [];

    const { store, runner } = makeFixture((req) => {
      started.push(req.slug);
      const deferred = Promise.withResolvers<WidgetExecutionResult>();
      pending.set(req.slug, deferred);
      return deferred.promise;
    }, 6);

    const runPromise = runner.runScheduledRefreshes();
    await expect.poll(() => started.length).toBe(WIDGET_LIMITS.maxConcurrentRefreshes);

    // Pause set directly in store without calling stopRefreshScheduler yet.
    store.setAutomationPause("user", "pause_race");
    for (const slug of started.slice()) {
      pending.get(slug)!.resolve(okResult(slug));
    }

    expect(await runPromise).toBe(WIDGET_LIMITS.maxConcurrentRefreshes);
    expect(started).toHaveLength(WIDGET_LIMITS.maxConcurrentRefreshes);
    expect(store.getSnapshot().widgetSnapshots).toHaveLength(WIDGET_LIMITS.maxConcurrentRefreshes);
  });

  it("aborts both queued and running scheduled refreshes on stopRefreshScheduler(true) without overwriting good snapshots", async () => {
    const pending = new Map<
      string,
      ReturnType<typeof Promise.withResolvers<WidgetExecutionResult>>
    >();
    const started: Array<string> = [];
    const signals = new Map<string, AbortSignal | undefined>();
    let seedMode = true;

    const { store, runner, widgets } = makeFixture((req) => {
      if (seedMode) return Promise.resolve(okResult(`good-${req.slug}`));
      started.push(req.slug);
      signals.set(req.slug, req.signal);
      const deferred = Promise.withResolvers<WidgetExecutionResult>();
      pending.set(req.slug, deferred);
      // Intentionally ignore req.signal on sched-w-1 to prove WidgetRunner does not hang.
      if (req.slug !== "sched-w-1") {
        req.signal?.addEventListener("abort", () => deferred.reject(new Error("aborted")), {
          once: true,
        });
      }
      return deferred.promise;
    }, 6);

    // Seed initial good snapshots for all 6 widgets.
    const seedTime = Date.parse("2026-01-01T00:00:00.000Z");
    expect(await runner.runScheduledRefreshes(seedTime)).toBe(6);
    const beforeStop = new Map(
      store.getSnapshot().widgetSnapshots.map((s) => [s.widgetId, s] as const),
    );
    expect(beforeStop.size).toBe(6);

    // Start a fresh scheduled refresh wave well past refreshSeconds.
    seedMode = false;
    const dueTime = epochMillis() + 120_000;
    const wave = runner.runScheduledRefreshes(dueTime);
    await expect.poll(() => started.length).toBe(WIDGET_LIMITS.maxConcurrentRefreshes);

    // Stop all aborts running refreshes and drops queued ones without writing error snapshots.
    store.setAutomationPause("user", "stop_all");
    runner.stopRefreshScheduler(true);
    for (const slug of started) {
      expect(signals.get(slug)?.aborted).toBe(true);
    }
    expect(await wave).toBe(0);
    expect(started).toHaveLength(WIDGET_LIMITS.maxConcurrentRefreshes);

    // Even if the slow uncooperative sandbox resolves later, it cannot overwrite the good snapshot.
    pending.get("sched-w-1")!.resolve(okResult("stale-after-abort"));
    await Promise.resolve();

    for (const widget of widgets) {
      const current = store.getSnapshot().widgetSnapshots.find((s) => s.widgetId === widget.id);
      expect(current).toEqual(beforeStop.get(widget.id));
      expect(current?.error).toBeNull();
    }

    // Manual user refresh still works while paused and after stopRefreshScheduler(true).
    seedMode = true;
    const manual = await runner.refreshWidget({
      actor: "user:test",
      widgetId: widgets[0]!.id,
      size: "l",
    });
    expect(manual.error).toBeNull();

    // Resume can immediately schedule and refresh all still-due widgets cleanly.
    store.setAutomationPause("user", null);
    expect(await runner.runScheduledRefreshes(dueTime + 120_000)).toBe(6);
  });
});
