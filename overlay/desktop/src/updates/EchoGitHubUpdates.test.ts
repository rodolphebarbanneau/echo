// oxlint-disable effecttsgo/node-builtin-import -- tests verify real streamed file bytes and SHA-512/SHA-256 digests on disk.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, assert, describe, it } from "@effect/vitest";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { DesktopUpdateState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import * as EchoGitHubUpdates from "./EchoGitHubUpdates.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const SAMPLE_DMG_BYTES = Buffer.from("ECHO-FAKE-DMG-BINARY-PAYLOAD-".repeat(256), "utf8");
const SAMPLE_DMG_SHA512 = NodeCrypto.createHash("sha512").update(SAMPLE_DMG_BYTES).digest("base64");
const SAMPLE_DMG_SHA256 = NodeCrypto.createHash("sha256").update(SAMPLE_DMG_BYTES).digest("hex");

const SAMPLE_LATEST_MAC_YML = [
  "version: '0.1.0-alpha.5'",
  "files:",
  "  - url: Echo-0.1.0-alpha.5-arm64.dmg",
  `    sha512: ${SAMPLE_DMG_SHA512}`,
  `    size: ${SAMPLE_DMG_BYTES.byteLength}`,
  "  - url: Echo-0.1.0-alpha.5-x64.dmg",
  `    sha512: ${SAMPLE_DMG_SHA512}`,
  `    size: ${SAMPLE_DMG_BYTES.byteLength}`,
  "releaseDate: '2026-12-11T12:00:00.000Z'",
  "",
].join("\n");

const SAMPLE_SHA256SUMS = [
  `${SAMPLE_DMG_SHA256}  Echo-0.1.0-alpha.5-arm64.dmg`,
  `${SAMPLE_DMG_SHA256}  Echo-0.1.0-alpha.5-x64.dmg`,
  `${SAMPLE_DMG_SHA256}  Echo-0.1.0-alpha.5-x64.exe`,
  `${SAMPLE_DMG_SHA256}  Echo-0.1.0-alpha.5-amd64.deb`,
  "",
].join("\n");

const SAMPLE_RELEASE_ALPHA_5: EchoGitHubUpdates.EchoGitHubRelease = {
  tag_name: "v0.1.0-alpha.5",
  name: "Echo v0.1.0-alpha.5",
  body: "## What's Changed\n- feat: native in-app desktop updates\n- fix: widget sandbox under Electron",
  draft: false,
  prerelease: false,
  published_at: "2026-12-11T12:00:00Z",
  html_url: "https://github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.5",
  assets: [
    {
      name: "latest-mac.yml",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/latest-mac.yml",
    },
    {
      name: "SHA256SUMS.txt",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/SHA256SUMS.txt",
    },
    {
      name: "Echo-0.1.0-alpha.5-x64.exe",
      size: SAMPLE_DMG_BYTES.byteLength,
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-x64.exe",
    },
    {
      name: "Echo-0.1.0-alpha.5-x64.exe.blockmap",
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-x64.exe.blockmap",
    },
    {
      name: "Echo-0.1.0-alpha.5-arm64.dmg",
      size: SAMPLE_DMG_BYTES.byteLength,
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-arm64.dmg",
    },
    {
      name: "Echo-0.1.0-alpha.5-x64.dmg",
      size: SAMPLE_DMG_BYTES.byteLength,
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-x64.dmg",
    },
    {
      name: "Echo-x86_64.AppImage",
      size: SAMPLE_DMG_BYTES.byteLength,
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-x86_64.AppImage",
    },
    {
      name: "Echo-arm64.AppImage",
      size: SAMPLE_DMG_BYTES.byteLength,
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-arm64.AppImage",
    },
    {
      name: "Echo-0.1.0-alpha.5-amd64.deb",
      size: SAMPLE_DMG_BYTES.byteLength,
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-amd64.deb",
    },
    {
      name: "Echo-0.1.0-alpha.5-arm64.deb",
      size: SAMPLE_DMG_BYTES.byteLength,
      browser_download_url:
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-arm64.deb",
    },
  ],
};

function makeEchoUpdatesHarness(options?: {
  readonly appVersion?: string;
  readonly platform?: NodeJS.Platform;
  readonly processArch?: string;
  readonly runningUnderArm64Translation?: boolean;
  readonly isPackaged?: boolean;
  readonly withAppUpdateYml?: boolean;
  readonly withUnsignedMacMarker?: boolean;
  readonly packageType?: string;
  readonly env?: Record<string, string | undefined>;
  readonly policy?: DesktopUpdatePolicy.UpdatePolicy;
  readonly openLocalPathResult?: string;
  readonly httpHandler?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse>;
}) {
  const tmpRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-updates-test-"));
  const baseDir = NodePath.join(tmpRoot, "base");
  const resourcesDir = NodePath.join(tmpRoot, "resources");
  NodeFS.mkdirSync(baseDir, { recursive: true });
  NodeFS.mkdirSync(resourcesDir, { recursive: true });
  cleanups.push(() => NodeFS.rmSync(tmpRoot, { recursive: true, force: true }));

  if (options?.withAppUpdateYml) {
    NodeFS.writeFileSync(
      NodePath.join(resourcesDir, "app-update.yml"),
      "provider: github\nowner: rodolphebarbanneau\nrepo: echo\nreleaseType: release\n",
      "utf8",
    );
  }
  if (options?.withUnsignedMacMarker) {
    NodeFS.writeFileSync(
      NodePath.join(resourcesDir, EchoGitHubUpdates.UNSIGNED_MACOS_MARKER_FILE),
      "unsigned-macos\n",
      "utf8",
    );
  }
  if (options?.packageType !== undefined) {
    NodeFS.writeFileSync(NodePath.join(resourcesDir, "package-type"), options.packageType, "utf8");
  }

  let upstreamCheckCount = 0;
  let httpRequestCount = 0;
  const openedLocalPaths: string[] = [];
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

  const layerPowerMonitor = Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, {
    ...ElectronPowerMonitor.make,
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

  const layerSshEnvironment = Layer.succeed(DesktopSshEnvironment.DesktopSshEnvironment, {
    discoverHosts: () => Effect.succeed([]),
    resolveHost: () => Effect.die("unexpected SSH resolution"),
    ensureEnvironment: () => Effect.die("unexpected SSH connection"),
    finishTunnelClaim: () => Effect.die("unexpected SSH claim"),
    disconnectEnvironment: () => Effect.die("unexpected SSH disconnect"),
    closeAllTunnels: Effect.void,
  });

  const defaultHttpHandler = (request: HttpClientRequest.HttpClientRequest) => {
    const url = request.url;
    if (url.includes("/releases?per_page=")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify([SAMPLE_RELEASE_ALPHA_5]), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }
    if (url.endsWith("/latest-mac.yml")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(SAMPLE_LATEST_MAC_YML, { status: 200 })),
      );
    }
    if (url.endsWith("/SHA256SUMS.txt")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(SAMPLE_SHA256SUMS, { status: 200 })),
      );
    }
    if (url.startsWith("https://github.com/rodolphebarbanneau/echo/releases/download/")) {
      const assetFile = url.split("/").pop() ?? "Echo.dmg";
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(null, {
            status: 302,
            headers: {
              location: `https://objects.githubusercontent.com/github-production-release-asset/${assetFile}`,
            },
          }),
        ),
      );
    }
    if (url.startsWith("https://objects.githubusercontent.com/")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(SAMPLE_DMG_BYTES, {
            status: 200,
            headers: { "content-length": String(SAMPLE_DMG_BYTES.byteLength) },
          }),
        ),
      );
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 })),
    );
  };

  const layerHttpClient = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        httpRequestCount += 1;
      }).pipe(Effect.andThen((options?.httpHandler ?? defaultHttpHandler)(request))),
    ),
  );

  const envConfig = DesktopConfig.layerTest({
    T3CODE_HOME: baseDir,
    ...options?.env,
  });

  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: tmpRoot,
    platform: options?.platform ?? "win32",
    processArch: options?.processArch ?? "x64",
    appVersion: options?.appVersion ?? "0.1.0-alpha.4",
    appPath: "/repo",
    isPackaged: options?.isPackaged ?? true,
    resourcesPath: resourcesDir,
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

  const layer = EchoGitHubUpdates.decorate(DesktopUpdates.layer, {
    openLocalPath: (filePath) =>
      Effect.sync(() => {
        openedLocalPaths.push(filePath);
        return options?.openLocalPathResult ?? "";
      }),
  }).pipe(
    Layer.provide(DesktopUpdatePolicy.layerTest(options?.policy)),
    Layer.provideMerge(layerHttpClient),
    Layer.provideMerge(layerUpdater),
    Layer.provideMerge(layerPowerMonitor),
    Layer.provideMerge(layerWindow),
    Layer.provideMerge(DesktopBackendPool.layerTest([stubBackendInstance])),
    Layer.provideMerge(layerSshEnvironment),
    Layer.provideMerge(DesktopState.layer),
    Layer.provideMerge(DesktopAppSettings.layerTest()),
    Layer.provideMerge(envConfig),
    Layer.provideMerge(layerEnvironment),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, EffectNodeCrypto.layer)),
  );

  return {
    layer,
    baseDir,
    openedLocalPaths,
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
        "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-x64.exe",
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
        "http://github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.5",
      ),
    );
    assert.isFalse(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "https://github.com/pingdotgg/t3code/releases/tag/v0.1.14",
      ),
    );
    assert.isFalse(EchoGitHubUpdates.isTrustedEchoDownloadUrl("https://evil.example.com/Echo.exe"));
    assert.isFalse(
      EchoGitHubUpdates.isTrustedEchoDownloadUrl(
        "https://user:pass@github.com/rodolphebarbanneau/echo/releases/tag/v0.1.0-alpha.5",
      ),
    );
  });

  it("parses SHA-512 from electron-updater manifests and SHA-256 from SHA256SUMS.txt", () => {
    assert.equal(
      EchoGitHubUpdates.parseManifestSha512ForAsset(
        SAMPLE_LATEST_MAC_YML,
        "Echo-0.1.0-alpha.5-arm64.dmg",
      ),
      SAMPLE_DMG_SHA512,
    );
    assert.isNull(
      EchoGitHubUpdates.parseManifestSha512ForAsset(SAMPLE_LATEST_MAC_YML, "Nonexistent.dmg"),
    );
    assert.equal(
      EchoGitHubUpdates.parseSha256ForAsset(SAMPLE_SHA256SUMS, "Echo-0.1.0-alpha.5-x64.exe"),
      SAMPLE_DMG_SHA256,
    );
  });

  it("selects the newest non-draft release on the active channel in semver order", () => {
    const selected = EchoGitHubUpdates.selectNewestEchoRelease(
      [
        { tag_name: "v0.1.0-alpha.10", draft: true },
        { tag_name: "v0.2.0-preview.20261211.1", prerelease: true },
        { tag_name: "v0.2.0-pr.42", prerelease: false },
        { tag_name: "v0.1.0-alpha.2", draft: false },
        { tag_name: "v0.1.0-alpha.5", draft: false, body: "- fix: alpha 5" },
        { tag_name: "v0.1.0-alpha.4", draft: false, body: "- feat: alpha 4" },
        { tag_name: "v0.1.0-nightly.20261211.1", draft: false },
      ],
      "0.1.0-alpha.2",
      "latest",
    );

    assert.isNotNull(selected);
    assert.equal(selected.newest.version, "0.1.0-alpha.5");
    assert.deepEqual(
      selected.newerReleases.map((entry) => entry.version),
      ["0.1.0-alpha.5", "0.1.0-alpha.4"],
    );
  });

  it("picks exact platform and architecture assets and ignores blockmaps", () => {
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_5, {
        platform: "win32",
        hostArch: "x64",
        isDebPackage: false,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-x64.exe",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_5, {
        platform: "darwin",
        hostArch: "arm64",
        isDebPackage: false,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-arm64.dmg",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_5, {
        platform: "linux",
        hostArch: "x64",
        isDebPackage: false,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-x86_64.AppImage",
    );
    assert.equal(
      EchoGitHubUpdates.pickEchoReleaseDownloadUrl(SAMPLE_RELEASE_ALPHA_5, {
        platform: "linux",
        hostArch: "arm64",
        isDebPackage: true,
      }),
      "https://github.com/rodolphebarbanneau/echo/releases/download/v0.1.0-alpha.5/Echo-0.1.0-alpha.5-arm64.deb",
    );
  });

  it("never substitutes a Linux installer built for another CPU", () => {
    const release = {
      ...SAMPLE_RELEASE_ALPHA_5,
      assets: SAMPLE_RELEASE_ALPHA_5.assets!.filter((asset) => asset.name.includes("arm64")),
    };
    for (const isDebPackage of [true, false]) {
      assert.isNull(
        EchoGitHubUpdates.pickEchoReleaseAsset(release, {
          platform: "linux",
          hostArch: "x64",
          isDebPackage,
        }),
      );
    }
  });
});

describe("EchoGitHubUpdates native delegation and unsigned macOS in-app installer", () => {
  it.effect("honors the reviewed release floor and guards track switches on unsigned macOS", () => {
    const harness = makeEchoUpdatesHarness({
      appVersion: "0.2.0-nightly.20261211.1",
      platform: "darwin",
      withUnsignedMacMarker: true,
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const unreviewed = yield* updates.setChannel("latest");
        assert.isNull(unreviewed.availableVersion);
        assert.deepEqual(unreviewed.trackMismatch, { buildChannel: "nightly" });

        const tooOld = yield* updates.setChannel("latest", { minimumVersion: "0.1.0-alpha.6" });
        assert.isNull(tooOld.availableVersion);
        const retry = yield* updates.check("remote-update", { allowDowngrade: true });
        assert.isNull(retry.state.availableVersion);

        const reviewed = yield* updates.setChannel("latest", { minimumVersion: "0.1.0-alpha.5" });
        assert.equal(reviewed.availableVersion, "0.1.0-alpha.5");
        const rechecked = yield* updates.check("remote-update", { allowDowngrade: true });
        assert.equal(rechecked.state.availableVersion, "0.1.0-alpha.5");
        assert.isTrue((yield* updates.download).completed);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("offers the newest release with a matching installer and checksum metadata", () => {
    const releases = [
      { ...SAMPLE_RELEASE_ALPHA_5, tag_name: "v0.1.0-alpha.7", assets: [] },
      {
        ...SAMPLE_RELEASE_ALPHA_5,
        tag_name: "v0.1.0-alpha.6",
        assets: SAMPLE_RELEASE_ALPHA_5.assets!.filter((asset) => asset.name.endsWith(".dmg")),
      },
      SAMPLE_RELEASE_ALPHA_5,
    ];
    const harness = makeEchoUpdatesHarness({
      platform: "darwin",
      withUnsignedMacMarker: true,
      httpHandler: (request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(JSON.stringify(releases)))),
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.check("web-ui")).state.availableVersion, "0.1.0-alpha.5");
        releases.pop();
        const missing = yield* updates.check("web-ui");
        assert.isNull(missing.state.availableVersion);
        assert.isFalse((yield* updates.download).accepted);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses a cached DMG replaced with different bytes after verification", () => {
    const harness = makeEchoUpdatesHarness({ platform: "darwin", withUnsignedMacMarker: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("web-ui");
        assert.isTrue((yield* updates.download).completed);
        const dmgPath = NodePath.join(harness.baseDir, "updates", "Echo-0.1.0-alpha.5-x64.dmg");
        NodeFS.writeFileSync(dmgPath, Buffer.alloc(SAMPLE_DMG_BYTES.byteLength));
        const result = yield* updates.installPrepared("0.1.0-alpha.5");
        assert.isFalse(result.accepted);
        assert.isNull(result.state.downloadedVersion);
        assert.equal(result.state.status, "available");
        assert.deepEqual(harness.openedLocalPaths, []);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect(
    "delegates 100% natively to upstream electron-updater on Windows NSIS, Linux AppImage/.deb, and signed macOS when app-update.yml is present",
    () =>
      Effect.gen(function* () {
        const cases = [
          { platform: "win32" as const, withAppUpdateYml: true },
          { platform: "linux" as const, withAppUpdateYml: true, packageType: "deb\n" },
          {
            platform: "linux" as const,
            withAppUpdateYml: true,
            env: { APPIMAGE: "/opt/Echo-x86_64.AppImage" },
          },
          { platform: "darwin" as const, withAppUpdateYml: true, withUnsignedMacMarker: false },
        ];

        for (const testCase of cases) {
          const harness = makeEchoUpdatesHarness(testCase);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const updates = yield* DesktopUpdates.DesktopUpdates;
              yield* updates.configure;
              assert.isTrue(Option.isNone(yield* updates.disabledReason));
              yield* updates.check("web-ui");
              assert.equal(harness.upstreamCheckCount(), 1);
              assert.equal(harness.httpRequestCount(), 0);
            }),
          ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
        }
      }),
  );

  it.effect(
    "downloads and verifies arch-matched DMG in-app on unsigned macOS and opens it locally without browser redirect",
    () => {
      const harness = makeEchoUpdatesHarness({
        appVersion: "0.1.0-alpha.4",
        platform: "darwin",
        processArch: "x64",
        runningUnderArm64Translation: true,
        withAppUpdateYml: true,
        withUnsignedMacMarker: true,
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          assert.isTrue(Option.isNone(yield* updates.disabledReason));
          assert.equal((yield* updates.getState).status, "idle");
          // Upstream Squirrel.Mac updater MUST NOT be triggered on unsigned macOS!
          assert.equal(harness.upstreamCheckCount(), 0);

          const checkResult = yield* updates.check("web-ui");
          assert.isTrue(checkResult.checked);
          assert.equal(checkResult.state.status, "available");
          assert.equal(checkResult.state.availableVersion, "0.1.0-alpha.5");

          const downloadResult = yield* updates.download;
          assert.isTrue(downloadResult.accepted);
          assert.isTrue(downloadResult.completed);
          assert.equal(downloadResult.state.status, "downloaded");
          assert.equal(downloadResult.state.downloadedVersion, "0.1.0-alpha.5");
          assert.equal(downloadResult.state.downloadPercent, 100);
          assert.isTrue(harness.sentStates.some((s) => s.status === "downloading"));

          // Under Rosetta on Apple Silicon, hostArch is arm64 -> verified arm64 DMG written to disk
          const expectedDmgPath = NodePath.join(
            harness.baseDir,
            "updates",
            "Echo-0.1.0-alpha.5-arm64.dmg",
          );
          assert.isTrue(NodeFS.existsSync(expectedDmgPath));
          assert.deepEqual(NodeFS.readFileSync(expectedDmgPath), SAMPLE_DMG_BYTES);

          const installResult = yield* updates.install;
          assert.isTrue(installResult.accepted);
          assert.isTrue(installResult.completed);
          assert.deepEqual(harness.openedLocalPaths, [expectedDmgPath]);
          assert.equal(harness.upstreamCheckCount(), 0);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect(
    "rejects tampered payloads on SHA-512 mismatch and untrusted download redirects cleanly",
    () => {
      const tampered = makeEchoUpdatesHarness({
        appVersion: "0.1.0-alpha.4",
        platform: "darwin",
        withAppUpdateYml: true,
        withUnsignedMacMarker: true,
        httpHandler: (request) => {
          if (request.url.includes("/releases?per_page=")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify([SAMPLE_RELEASE_ALPHA_5]), { status: 200 }),
              ),
            );
          }
          if (request.url.endsWith("/latest-mac.yml")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(SAMPLE_LATEST_MAC_YML, { status: 200 }),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(Buffer.from("CORRUPTED-BYTES"), { status: 200 }),
            ),
          );
        },
      });

      const untrustedRedirect = makeEchoUpdatesHarness({
        appVersion: "0.1.0-alpha.4",
        platform: "darwin",
        withAppUpdateYml: true,
        withUnsignedMacMarker: true,
        httpHandler: (request) => {
          if (request.url.includes("/releases?per_page=")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify([SAMPLE_RELEASE_ALPHA_5]), { status: 200 }),
              ),
            );
          }
          if (request.url.endsWith("/latest-mac.yml")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(SAMPLE_LATEST_MAC_YML, { status: 200 }),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(null, {
                status: 302,
                headers: { location: "https://evil.example.com/Echo.dmg" },
              }),
            ),
          );
        },
      });

      return Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            yield* updates.check("web-ui");
            const res = yield* updates.download;
            assert.isTrue(res.accepted);
            assert.isFalse(res.completed);
            assert.equal(res.state.errorContext, "download");
            assert.include(res.state.message ?? "", "integrity verification");
            // Temp .part file must be deleted cleanly
            const updatesDir = NodePath.join(tampered.baseDir, "updates");
            if (NodeFS.existsSync(updatesDir)) {
              assert.deepEqual(NodeFS.readdirSync(updatesDir), []);
            }
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), tampered.layer)));

        yield* Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            yield* updates.check("web-ui");
            const res = yield* updates.download;
            assert.isTrue(res.accepted);
            assert.isFalse(res.completed);
            assert.equal(res.state.errorContext, "download");
            assert.include(res.state.message ?? "", "untrusted download redirect");
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), untrustedRedirect.layer)));
      });
    },
  );

  it.effect(
    "recovers cleanly if cached DMG is deleted before install and polls on startup/hourly/resume",
    () => {
      const harness = makeEchoUpdatesHarness({
        appVersion: "0.1.0-alpha.4",
        platform: "darwin",
        withAppUpdateYml: true,
        withUnsignedMacMarker: true,
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          yield* TestClock.adjust("15 seconds");
          assert.equal((yield* updates.getState).status, "available");

          const dl = yield* updates.download;
          assert.isTrue(dl.completed);
          const dmgPath = NodePath.join(harness.baseDir, "updates", "Echo-0.1.0-alpha.5-x64.dmg");
          assert.isTrue(NodeFS.existsSync(dmgPath));

          // Simulate OS cache cleaner deleting downloaded DMG before user clicks Install
          NodeFS.rmSync(dmgPath, { force: true });
          const installRes = yield* updates.install;
          assert.isFalse(installRes.accepted);
          assert.equal(installRes.state.status, "available");
          assert.isNull(installRes.state.downloadedVersion);

          // Resume triggers a background check after startup delay
          const reqsBeforeResume = harness.httpRequestCount();
          harness.emitPowerEvent("resume");
          yield* TestClock.adjust("15 seconds");
          assert.isAbove(harness.httpRequestCount(), reqsBeforeResume);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect(
    "stays disabled when policy turns updates off, disableAutoUpdate is set, app is unpackaged, or Linux install is non-AppImage/non-deb",
    () => {
      const policyOff = makeEchoUpdatesHarness({
        withAppUpdateYml: true,
        withUnsignedMacMarker: true,
        platform: "darwin",
        policy: {
          ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
          mode: "off",
          message: "Admin disabled updates.",
        },
      });
      const envDisabled = makeEchoUpdatesHarness({
        withAppUpdateYml: true,
        env: { T3CODE_DISABLE_AUTO_UPDATE: "true" },
      });
      const unpackaged = makeEchoUpdatesHarness({
        isPackaged: false,
      });
      const linuxTarball = makeEchoUpdatesHarness({
        platform: "linux",
        withAppUpdateYml: true,
      });

      return Effect.gen(function* () {
        for (const harness of [policyOff, envDisabled, unpackaged, linuxTarball]) {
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
    },
  );
});
