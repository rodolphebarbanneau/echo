// oxlint-disable effecttsgo/node-builtin-import -- Disposable checkout fixtures exercise the real Git executable.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect, it } from "vite-plus/test";
import * as ServerSettings from "../../serverSettings.ts";
import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as Power from "../../background/HostPowerMonitor.ts";
import { layerRealGit } from "../../orchestration-v2/ProviderTurnStartService.testkit.ts";
import * as Broadcaster from "../../vcs/VcsStatusBroadcaster.ts";
import { safeStatusFailure } from "./passiveGit.ts";

const layer = Broadcaster.layer.pipe(
  Layer.provide(BackgroundPolicy.layer),
  Layer.provide(Layer.effect(Power.HostPowerMonitor, Power.make())),
  Layer.provide(
    Layer.succeed(Broadcaster.VcsAutoPullPolicy, { isEnabled: () => Effect.succeed(false) }),
  ),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerRealGit),
);

it.each([false, true])(
  "preserves stale index bytes and identifies a lock and corrupt index (commit %s)",
  async (commit) => {
    using temporary = fs.mkdtempDisposableSync(join(tmpdir(), "echo état "));
    const cwd = temporary.path;
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        windowsHide: true,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_INDEX_FILE: undefined,
          GIT_CONFIG_GLOBAL: "",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      });
    git("init", "--quiet");
    // A configured GitHub origin is context only. A local status read must
    // never fetch from it or require a GitHub account.
    git("remote", "add", "origin", "https://github.com/example/example.git");
    const file = join(cwd, "test.txt");
    const index = join(cwd, ".git", "index");
    fs.writeFileSync(file, "test");
    git("add", "test.txt");
    if (commit)
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "test");
    fs.utimesSync(file, 1600000000, 1600000000);
    const before = fs.readFileSync(index);
    const staged = git("ls-files", "--stage");
    const snapshot = () =>
      Effect.gen(function* () {
        const source = yield* Broadcaster.VcsStatusBroadcaster;
        return yield* source
          .streamStatus({ cwd, includeRemote: false, omitWorkingTreeFiles: true })
          .pipe(Stream.runHead);
      }).pipe(Effect.provide(layer), Effect.runPromise);
    for (let count = 0; count < 3; count++) {
      await expect(snapshot()).resolves.toMatchObject({
        value: { _tag: "snapshot", local: { isRepo: true, hasPrimaryRemote: true } },
      });
      expect(fs.readFileSync(index)).toEqual(before);
      expect(git("ls-files", "--stage")).toBe(staged);
      expect(fs.readFileSync(file, "utf8")).toBe("test");
    }
    fs.writeFileSync(index + ".lock", "held");
    await expect(snapshot()).rejects.toMatchObject({
      detail: expect.stringContaining("Git index is locked"),
    });
    expect(fs.readFileSync(index + ".lock", "utf8")).toBe("held");
    fs.unlinkSync(index + ".lock");
    await expect(snapshot()).resolves.toMatchObject({ value: { local: { isRepo: true } } });
    fs.writeFileSync(index, "broken");
    await expect(snapshot()).rejects.toMatchObject({
      operation: "GitVcsDriver.statusDetails.status",
      detail: "Git index unreadable.",
    });
    expect(fs.readFileSync(index, "utf8")).toBe("broken");
  },
);

it("never includes stderr in the detail passed to the RPC", () => {
  expect(safeStatusFailure("fatal: detected dubious ownership in repository at secret")).toBe(
    "Git ownership check failed.",
  );
  expect(safeStatusFailure("fatal: secret: Permission denied")).toBe("Git file access denied.");
  expect(safeStatusFailure("secret")).toBe("Git status failed.");
});
