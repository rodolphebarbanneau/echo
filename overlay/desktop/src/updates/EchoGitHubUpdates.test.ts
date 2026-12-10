import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { DesktopUpdateState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import * as EchoGitHubUpdates from "./EchoGitHubUpdates.ts";

const SAMPLE_RELEASE_ALPHA_3: EchoGitHubUpdates.EchoGitHubRelease = {
  tag_name: "v0.1.0-alpha.3",
  name: "Echo v0.1.0-alpha.3",
  body: "## What's Changed\n- feat: native in-app update notifications\n- fix: desktop reconnection stability",
  draft: false,
  prerelease: true,
  published_at: "2026-12-10T12:00:00Z",
  html_url: "https://github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.3",
  assets: [
    {
      name: "Echo-0.1.0-alpha.3-x64.exe",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x64.exe",
    },
    {
      name: "Echo-0.1.0-alpha.3-x64.exe.blockmap",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x64.exe.blockmap",
    },
    {
      name: "Echo-0.1.0-alpha.3-arm64.dmg",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-arm64.dmg",
    },
    {
      name: "Echo-0.1.0-alpha.3-x64.dmg",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x64.dmg",
    },
    {
      name: "Echo-0.1.0-alpha.3-x86_64.AppImage",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x86_64.AppImage",
    },
    {
      name: "Echo-0.1.0-alpha.3-arm64.AppImage",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-arm64.AppImage",
    },
    {
      name: "Echo-0.1.0-alpha.3-amd64.deb",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-amd64.deb",
    },
    {
      name: "Echo-0.1.0-alpha.3-arm64.deb",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-arm64.deb",
    },
  ],
};

function makeEchoUpdatesHarness(options?: {
  readonly appVersion?: string;
  readonly platform?: NodeJS.Platform;
  readonly processArch?: string;
  readonly runningUnderArm64Translation?: boolean;
  readonly isPackaged?: boolean;
  readonly packageType?: string;
  readonly env?: Record<string, string | undefined>;
  readonly policy?: DesktopUpdatePolicy.UpdatePolicy;
  readonly openExternalResult?: boolean;
  readonly httpHandler?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse>;
}) {
  let upstreamCheckCount = 0;
  let httpRequestCount = 0;
  const openedUrls: string[] = [];
  const sentStates: DesktopUpdateState[] = [];
  const powerListeners = new Map<string, Set<() => void>>();

  const layerUpdater = Layer.succeed(ElectronUpdater.ElectronUpdater, {
    setFeedURL: () => Effect.void,
    setAutoDownload: () => Effect.void,
    setAutoInstallOnAppQuit: () => Effect.void,
    setChannel: () => Effect.void,
    setAllowPrerelease: () => Effect.void,
    allowDowngrade: Effect.succeed(false),
    setAllowDowngrade: () => Effect.void,
    setFullChangelog: () => Effect.void,
    setDisableDifferentialDownload: () => Effect.void,
    checkForUpdates: Effect.sync(() => {
      upstreamCheckCount += 1;
    }),
    downloadUpdate: Effect.void,
    quitAndInstall: () => Effect.void,
    on: () => Effect.void,
  } satisfies ElectronUpdater.ElectronUpdater["Service"]);

  const layerPowerMonitor = Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor, {
    onSimpleEvent: (eventName, listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const set = powerListeners.get(eventName) ?? new Set();
          set.add(listener);
          powerListeners.set(eventName, set);
        }),
        () =>
          Effect.sync(() => {
            powerListeners.get(eventName)?.delete(listener);
          }),
      ).pipe(Effect.asVoid),
  });

  const layerShell = Layer.succeed(ElectronShell.ElectronShell, {
    openExternal: (rawUrl) =>
      Effect.sync(() => {
        if (typeof rawUrl === "string") {
          openedUrls.push(rawUrl);
        }
        return options?.openExternalResult ?? true;
      }),
    openSystemSettings: () => Effect.succeed(false),
    copyText: () => Effect.void,
  } satisfies ElectronShell.ElectronShell["Service"]);

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.die("unexpected BrowserWindow creation"),
    main: Effect.succeedNone,
    currentMainOrFirst: Effect.succeedNone,
    focusedMainOrFirst: Effect.succeedNone,
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    reveal: () => Effect.void,
    sendAll: (_channel, state) =>
      Effect.sync(() => {
        sentStates.push(state as DesktopUpdateState);
      }),
    destroyAll: Effect.void,
    syncAllAppearance: () => Effect.void,
  } satisfies ElectronWindow.ElectronWindow["Service"]);

  const layerSshEnvironment = Layer.mock(DesktopSshEnvironment.DesktopSshEnvironment, {
    closeAllTunnels: Effect.void,
  });

  const layerFileSystem = FileSystem.layerNoop({
    readFileString: (filePath) => {
      if (filePath.endsWith("package-type") && options?.packageType !== undefined) {
        return Effect.succeed(options.packageType);
      }
      return Effect.fail(
        PlatformError.systemError({
          module: "FileSystem",
          method: "readFileString",
          _tag: "NotFound",
          pathOrDescriptor: filePath,
        }),
      );
    },
    exists: () => Effect.succeed(false),
    makeDirectory: () => Effect.void,
    writeFileString: () => Effect.void,
    rename: () => Effect.void,
    remove: () => Effect.void,
  });

  const defaultHttpHandler = (request: HttpClientRequest.HttpClientRequest) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify([SAMPLE_RELEASE_ALPHA_3]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

  const layerHttpClient = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        httpRequestCount += 1;
      }).pipe(Effect.andThen((options?.httpHandler ?? defaultHttpHandler)(request))),
    ),
  );

  const envConfig = DesktopConfig.layerTest({
    T3CODE_HOME: `/tmp/echo-github-updates-test-${process.pid}`,
    ...options?.env,
  });

  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: `/tmp/echo-github-updates-home-${process.pid}`,
    platform: options?.platform ?? "win32",
    processArch: options?.processArch ?? "x64",
    appVersion: options?.appVersion ?? "0.1.0-alpha.2",
    appPath: "/repo",
    isPackaged: options?.isPackaged ?? true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: options?.runningUnderArm64Translation ?? false,
  }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, envConfig)));

  const stubBackendInstance: DesktopBackendPool.DesktopBackendInstance = {
    id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
    label: Effect.succeed("Primary"),
    start: Effect.void,
    stop: () => Effect.void,
    currentConfig: Effect.succeedNone,
    snapshot: Effect.succeed({
      desiredRunning: true,
      ready: true,
      activePid: Option.none(),
      restartAttempt: 0,
      restartScheduled: false,
    }),
    waitForReady: () => Effect.succeed(true),
  };

  const layer = EchoGitHubUpdates.decorate(DesktopUpdates.layer).pipe(
    Layer.provide(layerFileSystem),
    Layer.provide(DesktopUpdatePolicy.layerTest(options?.policy)),
    Layer.provideMerge(layerHttpClient),
    Layer.provideMerge(layerShell),
    Layer.provideMerge(layerUpdater),
    Layer.provideMerge(layerPowerMonitor),
    Layer.provideMerge(layerWindow),
    Layer.provideMerge(DesktopBackendPool.layerTest([stubBackendInstance])),
    Layer.provideMerge(layerSshEnvironment),
    Layer.provideMerge(DesktopState.layer),
    Layer.provideMerge(DesktopAppSettings.layerTest()),
    Layer.provideMerge(envConfig),
    Layer.provideMerge(layerEnvironment),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return {
    layer,
    openedUrls,
    sentStates,
    upstreamCheckCount: () => upstreamCheckCount,
    httpRequestCount: () => httpRequestCount,
    emitPowerEvent: (eventName: string) => {
      for (const listener of powerListeners.get(eventName) ?? []) {
        listener();
      }
    },
  };
}

describe("EchoGitHubUpdates helpers", () => {
  it("validates only trusted HTTPS Echo download hosts", () => {
    assert.isTrue(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x64.exe",
      ),
    );
    assert.isTrue(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "https://objects.githubusercontent.com/github-production-release-asset-123/Echo.dmg",
      ),
    );
    assert.isTrue(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "https://release-assets.githubusercontent.com/assets/Echo.AppImage",
      ),
    );

    assert.isFalse(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "http://github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.3",
      ),
    );
    assert.isFalse(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "https://github.com/pingdotgg/t3code/releases/tag/v0.1.14",
      ),
    );
    assert.isFalse(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl("https://evil.example.com/Echo.exe"),
    );
    assert.isFalse(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "https://user:pass@github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.3",
      ),
    );
  });

  it("normalizes semver release tags and rejects non-semver tags", () => {
    assert.equal(EchoGitHubUpdates.normalizeReleaseVersion("v0.1.0-alpha.3"), "0.1.0-alpha.3");
    assert.equal(EchoGitHubUpdates.normalizeReleaseVersion("0.2.0"), "0.2.0");
    assert.isNull(EchoGitHubUpdates.normalizeReleaseVersion("update-feed"));
    assert.isNull(EchoGitHubUpdates.normalizeReleaseVersion(""));
  });

  it("selects the newest non-draft release on the active channel in semver order", () => {
    const selected = EchoGitHubUpdates.selectNewestEchoRelease(
      [
        { tag_name: "v0.1.0-alpha.10", draft: true },
        { tag_name: "v0.1.0-alpha.2", draft: false },
        { tag_name: "v0.1.0-alpha.4", draft: false, body: "- fix: alpha 4" },
        { tag_name: "v0.1.0-alpha.3", draft: false, body: "- feat: alpha 3" },
        { tag_name: "v0.1.0-nightly.20261210.1", draft: false },
      ],
      "0.1.0-alpha.2",
      "latest",
    );

    assert.isNotNull(selected);
    assert.equal(selected.newest.version, "0.1.0-alpha.4");
    assert.deepEqual(
      selected.newerReleases.map((entry) => entry.version),
      ["0.1.0-alpha.4", "0.1.0-alpha.3"],
    );

    const noneNewer = EchoGitHubUpdates.selectNewestEchoRelease(
      [{ tag_name: "v0.1.0-alpha.2", draft: false }],
      "0.1.0-alpha.2",
      "latest",
    );
    assert.isNull(noneNewer);
  });

  it("picks the exact platform and architecture installer asset and ignores blockmaps", () => {
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_3, {
        platform: "win32",
        hostArch: "x64",
        isDebPackage: false,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x64.exe",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_3, {
        platform: "darwin",
        hostArch: "arm64",
        isDebPackage: false,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-arm64.dmg",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_3, {
        platform: "darwin",
        hostArch: "x64",
        isDebPackage: false,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x64.dmg",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_3, {
        platform: "linux",
        hostArch: "x64",
        isDebPackage: false,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-x86_64.AppImage",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_3, {
        platform: "linux",
        hostArch: "x64",
        isDebPackage: true,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-amd64.deb",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_3, {
        platform: "linux",
        hostArch: "arm64",
        isDebPackage: true,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-arm64.deb",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(
        {
          tag_name: "v0.1.0-alpha.3",
          html_url: "https://github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.3",
          assets: [
            {
              name: "Echo-0.1.0-alpha.3-x64.exe",
              browser_download_url: "https://untrusted.example.com/Echo.exe",
            },
          ],
        },
        { platform: "win32", hostArch: "x64", isDebPackage: false },
      ),
      "https://github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.3",
    );
  });
});

describe("EchoGitHubUpdates service decorator", () => {
  it.effect("checks GitHub Releases on unsigned packaged builds and opens matching installer on download", () => {
    const harness = makeEchoUpdatesHarness({
      appVersion: "0.1.0-alpha.2",
      platform: "darwin",
      processArch: "x64",
      runningUnderArm64Translation: true,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        assert.isTrue(Option.isNone(yield* updates.disabledReason));
        assert.equal((yield* updates.getState).status, "idle");

        const checkResult = yield* updates.check("web-ui");
        assert.isTrue(checkResult.checked);
        assert.equal(checkResult.state.status, "available");
        assert.equal(checkResult.state.availableVersion, "0.1.0-alpha.3");
        assert.lengthOf(checkResult.state.releaseNotes, 1);
        assert.equal(checkResult.state.releaseNotes[0]?.version, "0.1.0-alpha.3");
        assert.include(
          checkResult.state.releaseNotes[0]?.items ?? [],
          "feat: native in-app update notifications",
        );

        const downloadResult = yield* updates.download;
        assert.isTrue(downloadResult.accepted);
        assert.isFalse(downloadResult.completed);
        assert.equal(downloadResult.state.status, "available");
        assert.isNull(downloadResult.state.message);
        // Under Rosetta on Apple Silicon, hostArch is arm64 so download opens the native arm64 DMG.
        assert.deepEqual(harness.openedUrls, [
          "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-arm64.dmg",
        ]);
        assert.equal(harness.upstreamCheckCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("reports up-to-date when running the latest Echo release", () => {
    const harness = makeEchoUpdatesHarness({
      appVersion: "0.1.0-alpha.3",
      platform: "win32",
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const result = yield* updates.check("web-ui");
        assert.isTrue(result.checked);
        assert.equal(result.state.status, "up-to-date");
        assert.isNull(result.state.availableVersion);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("reports a clean error when GitHub Releases returns rate limit or fails to open download URL", () => {
    const rateLimited = makeEchoUpdatesHarness({
      httpHandler: (request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("rate limit", { status: 403 })),
        ),
    });

    const openFailed = makeEchoUpdatesHarness({
      openExternalResult: false,
    });

    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          const result = yield* updates.check("web-ui");
          assert.isTrue(result.checked);
          assert.equal(result.state.status, "error");
          assert.equal(result.state.errorContext, "check");
          assert.include(result.state.message ?? "", "rate limit");
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), rateLimited.layer)));

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* updates.check("web-ui");
          const result = yield* updates.download;
          assert.isTrue(result.accepted);
          assert.isFalse(result.completed);
          assert.equal(result.state.errorContext, "download");
          assert.include(result.state.message ?? "", "Could not open");
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), openFailed.layer)));
    });
  });

  it.effect("delegates transparently to upstream Stage 2 updater when upstream feed is active", () => {
    const harness = makeEchoUpdatesHarness({
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "true" },
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("web-ui");

        assert.equal(harness.upstreamCheckCount(), 1);
        assert.equal(harness.httpRequestCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("stays disabled when policy turns updates off, disableAutoUpdate is set, or app is unpackaged", () => {
    const policyOff = makeEchoUpdatesHarness({
      policy: {
        ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
        mode: "off",
        message: "Admin disabled updates.",
      },
    });
    const envDisabled = makeEchoUpdatesHarness({
      env: { T3CODE_DISABLE_AUTO_UPDATE: "true" },
    });
    const unpackaged = makeEchoUpdatesHarness({
      isPackaged: false,
    });

    return Effect.gen(function* () {
      for (const harness of [policyOff, envDisabled, unpackaged]) {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            assert.isTrue(Option.isSome(yield* updates.disabledReason));
            assert.equal((yield* updates.getState).status, "disabled");
            assert.isFalse((yield* updates.check("web-ui")).checked);
            assert.equal(harness.httpRequestCount(), 0);
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      }
    });
  });

  it.effect("polls GitHub Releases on startup, hourly, and after system resume", () => {
    const harness = makeEchoUpdatesHarness({
      appVersion: "0.1.0-alpha.2",
      platform: "linux",
      packageType: "deb\n",
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.httpRequestCount(), 1);

        yield* TestClock.adjust("1 hour");
        assert.equal(harness.httpRequestCount(), 2);

        harness.emitPowerEvent("resume");
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.httpRequestCount(), 3);

        yield* updates.download;
        assert.deepEqual(harness.openedUrls, [
          "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.3/Echo-0.1.0-alpha.3-amd64.deb",
        ]);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
