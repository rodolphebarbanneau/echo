// oxlint-disable-next-line effecttsgo/node-builtin-import -- streaming SHA-512/SHA-256 verification of downloaded installers.
import * as NodeCrypto from "node:crypto";
import type {
  DesktopRuntimeArch,
  DesktopUpdateChannel,
  DesktopUpdateState,
} from "@t3tools/contracts";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { normalizeDesktopUpdateReleaseNotes } from "./releaseNotes.ts";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadLost,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "./updateMachine.ts";

export const ECHO_GITHUB_REPOSITORY = "rodolphebarbanneau/echo";
export const ECHO_GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${ECHO_GITHUB_REPOSITORY}/releases?per_page=15`;
export const ECHO_GITHUB_RELEASES_PAGE_URL = `https://github.com/${ECHO_GITHUB_REPOSITORY}/releases`;
export const UNSIGNED_MACOS_MARKER_FILE = "echo-unsigned-macos";

const GITHUB_REQUEST_TIMEOUT = Duration.seconds(15);
const INSTALLER_DOWNLOAD_TIMEOUT = Duration.minutes(10);
const AUTO_UPDATE_STARTUP_DELAY = "15 seconds";
const AUTO_UPDATE_POLL_INTERVAL = "1 hour";
const AUTO_UPDATE_RETRY_DELAY = "2 minutes";
const MAX_DOWNLOAD_REDIRECTS = 5;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024; // 1 GiB

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

const ECHO_RELEASES_PATH_PREFIX = `/${ECHO_GITHUB_REPOSITORY}/releases/`;

const GitHubReleaseAssetSchema = Schema.Struct({
  name: Schema.String,
  browser_download_url: Schema.String,
  size: Schema.optional(Schema.Number),
});
export type EchoGitHubReleaseAsset = typeof GitHubReleaseAssetSchema.Type;

const GitHubReleaseSchema = Schema.Struct({
  tag_name: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  draft: Schema.optional(Schema.Boolean),
  prerelease: Schema.optional(Schema.Boolean),
  published_at: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
  assets: Schema.optional(Schema.Array(GitHubReleaseAssetSchema)),
});
export type EchoGitHubRelease = typeof GitHubReleaseSchema.Type;

const GitHubReleaseListSchema = Schema.Array(GitHubReleaseSchema);
const decodeGitHubReleaseList = Schema.decodeUnknownEffect(GitHubReleaseListSchema);

const currentIsoTimestamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const {
  logInfo: logEchoUpdaterInfo,
  logWarning: logEchoUpdaterWarning,
  logError: logEchoUpdaterError,
} = DesktopObservability.makeComponentLogger("echo-github-updates");

export interface EchoGitHubUpdatesOptions {
  readonly releasesApiUrl?: string | undefined;
  readonly forceGitHubMode?: boolean | undefined;
  readonly openLocalPath?: ((filePath: string) => Effect.Effect<string>) | undefined;
}

export interface SelectedEchoRelease {
  readonly newest: {
    readonly release: EchoGitHubRelease;
    readonly version: string;
  };
  readonly newerReleases: ReadonlyArray<{
    readonly release: EchoGitHubRelease;
    readonly version: string;
  }>;
}

export interface EchoReleaseDownloadTarget {
  readonly version: string;
  readonly assetName: string;
  readonly downloadUrl: string;
  readonly expectedSize: number | null;
  readonly manifestUrl: string | null;
  readonly sha256SumsUrl: string | null;
}

interface DownloadedInstallerRecord {
  readonly version: string;
  readonly filePath: string;
  readonly downloadedBytes: number;
  readonly checksum: {
    readonly algorithm: "sha512" | "sha256";
    readonly digest: string;
  };
}

export function isTrustedEchoDownloadUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username.length > 0 || parsed.password.length > 0) return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "github.com") {
      return parsed.pathname.toLowerCase().startsWith(ECHO_RELEASES_PATH_PREFIX);
    }
    return TRUSTED_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function normalizeReleaseVersion(tagName: string): string | null {
  const trimmed = tagName.trim();
  if (trimmed.length === 0) return null;
  const candidate = trimmed.replace(/^v/i, "");
  return parseSemver(candidate) ? candidate : null;
}

export function selectNewestEchoRelease(
  releases: ReadonlyArray<EchoGitHubRelease>,
  currentVersion: string,
  channel: DesktopUpdateChannel,
  options?: { readonly minimumVersion?: string | undefined; readonly allowDowngrade?: boolean },
): SelectedEchoRelease | null {
  const seenVersions = new Set<string>();
  const candidates: Array<{ readonly release: EchoGitHubRelease; readonly version: string }> = [];

  for (const release of releases) {
    if (release.draft === true) continue;
    const version = normalizeReleaseVersion(release.tag_name);
    if (version === null) continue;
    if (desktopUpdateChannelOf(version) !== channel) continue;
    // Echo ships alpha tags on latest. Preview and PR builds have no public update feed.
    if (
      channel === "latest" &&
      (release.prerelease || /-(?:preview|pr|nightly)\./iu.test(version))
    ) {
      continue;
    }
    if (
      options?.minimumVersion !== undefined &&
      compareSemverVersions(version, options.minimumVersion) < 0
    ) {
      continue;
    }
    const comparison = compareSemverVersions(version, currentVersion);
    if (comparison === 0 || (comparison < 0 && !options?.allowDowngrade)) continue;
    if (seenVersions.has(version)) continue;
    seenVersions.add(version);
    candidates.push({ release, version });
  }

  if (candidates.length === 0) return null;
  candidates.sort((left, right) => compareSemverVersions(right.version, left.version));

  const newest = candidates[0];
  if (!newest) return null;
  return { newest, newerReleases: candidates };
}

function findTrustedAsset(
  assets: ReadonlyArray<EchoGitHubReleaseAsset>,
  predicate: (lowerName: string) => boolean,
): EchoGitHubReleaseAsset | null {
  for (const asset of assets) {
    const lowerName = asset.name.toLowerCase();
    if (lowerName.endsWith(".blockmap")) continue;
    if (!predicate(lowerName)) continue;
    if (isTrustedEchoDownloadUrl(asset.browser_download_url)) {
      return asset;
    }
  }
  return null;
}

export function pickEchoReleaseAsset(
  release: EchoGitHubRelease,
  target: {
    readonly platform: NodeJS.Platform;
    readonly hostArch: DesktopRuntimeArch;
    readonly isDebPackage: boolean;
  },
): EchoGitHubReleaseAsset | null {
  const assets = release.assets ?? [];

  if (target.platform === "win32") {
    return (
      findTrustedAsset(assets, (name) => name.endsWith("-x64.exe")) ??
      findTrustedAsset(assets, (name) => name.endsWith(".exe"))
    );
  }
  if (target.platform === "darwin") {
    if (target.hostArch === "arm64") {
      return (
        findTrustedAsset(assets, (name) => name.endsWith("-arm64.dmg")) ??
        findTrustedAsset(assets, (name) => name.endsWith(".dmg") && !name.includes("-x64.dmg"))
      );
    }
    if (target.hostArch === "x64") {
      return (
        findTrustedAsset(assets, (name) => name.endsWith("-x64.dmg")) ??
        findTrustedAsset(assets, (name) => name.endsWith(".dmg") && !name.includes("-arm64.dmg"))
      );
    }
    return findTrustedAsset(assets, (name) => name.endsWith(".dmg"));
  }
  if (target.platform === "linux") {
    const isArm64 = target.hostArch === "arm64";
    const matchesArch = (name: string) =>
      isArm64
        ? name.includes("arm64") || name.includes("aarch64")
        : name.includes("x86_64") || name.includes("amd64") || name.includes("x64");

    const suffix = target.isDebPackage ? ".deb" : ".appimage";
    return findTrustedAsset(assets, (name) => name.endsWith(suffix) && matchesArch(name));
  }
  return null;
}

export function pickEchoReleaseDownloadUrl(
  release: EchoGitHubRelease,
  target: {
    readonly platform: NodeJS.Platform;
    readonly hostArch: DesktopRuntimeArch;
    readonly isDebPackage: boolean;
  },
): string {
  const matched = pickEchoReleaseAsset(release, target);
  if (matched !== null) {
    return matched.browser_download_url;
  }
  if (isTrustedEchoDownloadUrl(release.html_url)) {
    return release.html_url;
  }
  const normalizedVersion = normalizeReleaseVersion(release.tag_name);
  if (normalizedVersion !== null) {
    const tagUrl = `${ECHO_GITHUB_RELEASES_PAGE_URL}/tag/v${encodeURIComponent(normalizedVersion)}`;
    if (isTrustedEchoDownloadUrl(tagUrl)) {
      return tagUrl;
    }
  }
  return ECHO_GITHUB_RELEASES_PAGE_URL;
}

function findManifestAssetUrl(
  release: EchoGitHubRelease,
  platform: NodeJS.Platform,
  hostArch: DesktopRuntimeArch,
  channel: DesktopUpdateChannel,
): string | null {
  const prefix = channel === "nightly" ? "nightly" : "latest";
  const expectedNames =
    platform === "darwin"
      ? [`${prefix}-mac.yml`]
      : platform === "win32"
        ? [`${prefix}.yml`]
        : platform === "linux"
          ? hostArch === "arm64"
            ? [`${prefix}-linux-arm64.yml`, `${prefix}-linux.yml`]
            : [`${prefix}-linux.yml`]
          : [];
  const assets = release.assets ?? [];
  for (const expected of expectedNames) {
    const found = findTrustedAsset(assets, (lower) => lower === expected);
    if (found) return found.browser_download_url;
  }
  return null;
}

function findSha256SumsAssetUrl(release: EchoGitHubRelease): string | null {
  const found = findTrustedAsset(release.assets ?? [], (lower) => lower === "sha256sums.txt");
  return found?.browser_download_url ?? null;
}

function stripYamlSingleQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Extracts the expected base64 SHA-512 digest for `assetName` from an electron-updater YAML
 * manifest (`latest-mac.yml`, `latest.yml`, `latest-linux*.yml`).
 */
export function parseManifestSha512ForAsset(manifestYml: string, assetName: string): string | null {
  const targetLower = assetName.trim().toLowerCase();
  let currentUrl: string | null = null;
  let currentSha512: string | null = null;

  const commit = (): string | null => {
    if (currentUrl !== null && currentSha512 !== null) {
      const normalized = currentUrl.split("/").pop()?.toLowerCase() ?? currentUrl.toLowerCase();
      if (normalized === targetLower && currentSha512.length > 0) {
        return currentSha512;
      }
    }
    return null;
  };

  for (const rawLine of manifestYml.split(/\r?\n/u)) {
    const line = rawLine.trimEnd();
    const urlMatch = /^  - url:\s*(.+)$/u.exec(line);
    if (urlMatch?.[1]) {
      const hit = commit();
      if (hit !== null) return hit;
      currentUrl = stripYamlSingleQuotes(urlMatch[1]);
      currentSha512 = null;
      continue;
    }
    const shaMatch = /^    sha512:\s*(.+)$/u.exec(line);
    if (shaMatch?.[1] && currentUrl !== null) {
      currentSha512 = stripYamlSingleQuotes(shaMatch[1]);
      continue;
    }
    if (!line.startsWith(" ") && line.length > 0 && line !== "files:") {
      const hit = commit();
      if (hit !== null) return hit;
      currentUrl = null;
      currentSha512 = null;
    }
  }
  return commit();
}

/**
 * Extracts the expected lowercase hex SHA-256 digest for `assetName` from `SHA256SUMS.txt`.
 */
export function parseSha256ForAsset(sumsText: string, assetName: string): string | null {
  const targetLower = assetName.trim().toLowerCase();
  for (const rawLine of sumsText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/iu.exec(line);
    if (!match?.[1] || !match[2]) continue;
    const candidate = match[2].trim().split(/[\\/]/u).pop()?.toLowerCase() ?? "";
    if (candidate === targetLower) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

function timingSafeStringEqual(actual: string, expected: string): boolean {
  const left = Buffer.from(actual, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return NodeCrypto.timingSafeEqual(left, right);
}

class GitHubReleaseFetchError extends Schema.TaggedError<
  GitHubReleaseFetchError,
  { readonly brand: unique symbol }
>()("GitHubReleaseFetchError", {
  userMessage: Schema.String,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.userMessage;
  }
}

class InstallerDownloadError extends Schema.TaggedError<
  InstallerDownloadError,
  { readonly brand: unique symbol }
>()("InstallerDownloadError", {
  userMessage: Schema.String,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.userMessage;
  }
}

const isInstallerDownloadError = Schema.is(InstallerDownloadError);

const isBackgroundPollReason = (reason: string): boolean =>
  reason === "startup" || reason === "poll" || reason === "resume" || reason.endsWith("-retry");

function shouldBroadcastProgress(currentPercent: number | null, nextPercent: number): boolean {
  if (currentPercent === null) return true;
  if (nextPercent >= 100 && currentPercent < 100) return true;
  return Math.floor(nextPercent / 5) !== Math.floor(currentPercent / 5);
}

function sanitizeInstallerFileName(rawName: string): string {
  const base = rawName.split(/[\\/]/u).pop() ?? "Echo-Installer";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/gu, "_").replace(/^\.+/, "");
  return cleaned.length > 0 ? cleaned : "Echo-Installer";
}

/**
 * Echo desktop update service decorator.
 *
 * - On Windows (NSIS), Linux (AppImage and `.deb`), and signed macOS, delegates 100% natively to
 *   upstream T3 Code's `DesktopUpdates` (`electron-updater`: in-app check, progress bar, SHA-512
 *   verification, and silent install & relaunch).
 * - On unsigned macOS builds (`resources/echo-unsigned-macos` present, where Squirrel.Mac would
 *   reject ad-hoc code signatures on restart) or packaged builds missing `app-update.yml`, checks
 *   `rodolphebarbanneau/echo` GitHub Releases, downloads and cryptographically verifies the
 *   arch-matched installer in-app with live progress, and opens it directly on disk (mounting the
 *   `.dmg` in Finder) with zero browser redirects.
 */
/** @public */
export const make = Effect.fn("echo.updates.make")(function* (
  options: EchoGitHubUpdatesOptions = {},
) {
  const upstream = yield* DesktopUpdates.DesktopUpdates;
  const config = yield* DesktopConfig.DesktopConfig;
  const desktopState = yield* DesktopState.DesktopState;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const policy = yield* DesktopUpdatePolicy.DesktopUpdatePolicy;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const fileSystem = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;

  const releasesApiUrl = options.releasesApiUrl ?? ECHO_GITHUB_RELEASES_API_URL;
  const openLocalPath =
    options.openLocalPath ??
    (() => Effect.succeed("Local installer opener is not configured in this build."));

  const githubModeRef = yield* Ref.make(false);
  const isDebPackageRef = yield* Ref.make(false);
  const activeActionRef = yield* Ref.make<
    Option.Option<"check" | "download" | "install" | "channel">
  >(Option.none());
  const lastCheckFailedRef = yield* Ref.make(false);
  // Only a reviewed track switch supplies a minimum version. Never infer one after a restart.
  const releaseFloorRef = yield* Ref.make<string | undefined>(undefined);
  const downloadTargetRef = yield* Ref.make<Option.Option<EchoReleaseDownloadTarget>>(
    Option.none(),
  );
  const downloadedInstallerRef = yield* Ref.make<Option.Option<DownloadedInstallerRecord>>(
    Option.none(),
  );
  const githubStateRef = yield* Ref.make<DesktopUpdateState>(
    createInitialDesktopUpdateState(
      environment.appVersion,
      environment.runtimeInfo,
      environment.defaultDesktopSettings.updateChannel,
    ),
  );
  const githubStateChanges = yield* PubSub.sliding<DesktopUpdateState>(16);
  const stateMutex = yield* Semaphore.make(1);

  const channelBlockedReason = (channel: DesktopUpdateChannel): Option.Option<string> =>
    channel === "nightly" && !policy.allowNightly
      ? Option.some(
          `${policy.message ?? "Your administrator manages Echo updates."} Nightly builds are not available.`,
        )
      : Option.none();

  const makeBaseGitHubState = (channel: DesktopUpdateChannel): DesktopUpdateState => {
    const blocked = channelBlockedReason(channel);
    const initial = createInitialDesktopUpdateState(
      environment.appVersion,
      environment.runtimeInfo,
      channel,
    );
    if (Option.isSome(blocked)) {
      return {
        ...initial,
        enabled: false,
        status: "disabled",
        message: blocked.value,
        channelBlockedByPolicy: true,
      };
    }
    return {
      ...initial,
      enabled: true,
      status: "idle",
    };
  };

  const emitGitHubState = Ref.get(githubStateRef).pipe(
    Effect.flatMap((state) => electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state)),
  );

  const setGitHubState = (state: DesktopUpdateState): Effect.Effect<void> =>
    stateMutex
      .withPermits(1)(
        Ref.set(githubStateRef, state).pipe(
          Effect.andThen(PubSub.publish(githubStateChanges, state)),
        ),
      )
      .pipe(Effect.andThen(emitGitHubState));

  const tryAcquireAction = (
    action: "check" | "download" | "install" | "channel",
  ): Effect.Effect<boolean> =>
    Ref.modify(activeActionRef, (current) =>
      Option.isNone(current) ? ([true, Option.some(action)] as const) : ([false, current] as const),
    );

  const releaseAction = (
    action: "check" | "download" | "install" | "channel",
  ): Effect.Effect<void> =>
    Ref.update(activeActionRef, (current) =>
      Option.isSome(current) && current.value === action ? Option.none() : current,
    );

  const detectDebPackage =
    environment.platform !== "linux"
      ? Effect.succeed(false)
      : fileSystem
          .readFileString(environment.path.join(environment.resourcesPath, "package-type"))
          .pipe(
            Effect.map((value) => value.trim() === "deb"),
            Effect.orElseSucceed(() => false),
          );

  const detectUnsignedMacMarker =
    environment.platform !== "darwin"
      ? Effect.succeed(false)
      : fileSystem
          .exists(environment.path.join(environment.resourcesPath, UNSIGNED_MACOS_MARKER_FILE))
          .pipe(Effect.orElseSucceed(() => false));

  const executeTrustedGet = Effect.fn("echo.updates.executeTrustedGet")(function* (
    initialUrl: string,
    timeout: Duration.Input,
  ): Effect.fn.Return<HttpClientResponse.HttpClientResponse, InstallerDownloadError, Scope.Scope> {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_DOWNLOAD_REDIRECTS; hop += 1) {
      if (!isTrustedEchoDownloadUrl(currentUrl)) {
        return yield* new InstallerDownloadError({
          userMessage: "Blocked an untrusted download redirect while fetching the Echo update.",
          detail: `untrusted host at hop ${hop}`,
        });
      }
      const request = HttpClientRequest.get(currentUrl).pipe(
        HttpClientRequest.setHeader("User-Agent", `Echo/${environment.appVersion}`),
      );
      const responseOption = yield* httpClient.execute(request).pipe(
        Effect.mapError(
          (error) =>
            new InstallerDownloadError({
              userMessage: "Could not download the Echo update from GitHub Releases.",
              detail: String(error),
            }),
        ),
        Effect.timeoutOption(timeout),
      );
      if (Option.isNone(responseOption)) {
        return yield* new InstallerDownloadError({
          userMessage: "Timed out while downloading the Echo update.",
          detail: "download timeout",
        });
      }
      const response = responseOption.value;
      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const location = response.headers.location;
        if (!location) {
          return yield* new InstallerDownloadError({
            userMessage: "GitHub Releases returned an incomplete redirect.",
            detail: `HTTP ${response.status} without location`,
          });
        }
        const resolvedUrl = yield* Effect.try({
          try: () => new URL(location, currentUrl).href,
          catch: () =>
            new InstallerDownloadError({
              userMessage: "GitHub Releases returned an invalid redirect URL.",
              detail: `HTTP ${response.status} malformed location`,
            }),
        });
        currentUrl = resolvedUrl;
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        return yield* new InstallerDownloadError({
          userMessage: `GitHub Releases returned HTTP ${response.status} while downloading the update.`,
          detail: `HTTP ${response.status}`,
        });
      }
      return response;
    }
    return yield* new InstallerDownloadError({
      userMessage: "Too many redirects while downloading the Echo update.",
      detail: `exceeded ${MAX_DOWNLOAD_REDIRECTS} redirects`,
    });
  });

  const fetchTrustedTextAsset = (url: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const response = yield* executeTrustedGet(url, GITHUB_REQUEST_TIMEOUT);
        return yield* response.text.pipe(
          Effect.mapError(
            (error) =>
              new InstallerDownloadError({
                userMessage: "Could not read update checksum metadata from GitHub Releases.",
                detail: String(error),
              }),
          ),
        );
      }),
    );

  const resolveExpectedChecksum = Effect.fn("echo.updates.resolveExpectedChecksum")(function* (
    target: EchoReleaseDownloadTarget,
  ) {
    if (target.manifestUrl !== null) {
      const manifestResult = yield* fetchTrustedTextAsset(target.manifestUrl).pipe(Effect.result);
      if (manifestResult._tag === "Success") {
        const sha512 = parseManifestSha512ForAsset(manifestResult.success, target.assetName);
        if (sha512 !== null) {
          return { algorithm: "sha512" as const, digest: sha512 };
        }
      }
    }
    if (target.sha256SumsUrl !== null) {
      const sumsResult = yield* fetchTrustedTextAsset(target.sha256SumsUrl).pipe(Effect.result);
      if (sumsResult._tag === "Success") {
        const sha256 = parseSha256ForAsset(sumsResult.success, target.assetName);
        if (sha256 !== null) {
          return { algorithm: "sha256" as const, digest: sha256 };
        }
      }
    }
    return yield* new InstallerDownloadError({
      userMessage:
        "Could not verify update integrity because checksum metadata is missing for this release.",
      detail: `no sha512 or sha256 checksum found for ${target.assetName}`,
    });
  });

  const fetchGitHubReleases = Effect.gen(function* () {
    const request = HttpClientRequest.get(releasesApiUrl).pipe(
      HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
      HttpClientRequest.setHeader("User-Agent", `Echo/${environment.appVersion}`),
      HttpClientRequest.setHeader("X-GitHub-Api-Version", "2022-11-28"),
    );

    const response = yield* httpClient.execute(request).pipe(
      Effect.mapError(
        (error) =>
          new GitHubReleaseFetchError({
            userMessage: "Could not reach GitHub Releases to check for updates.",
            detail: String(error),
          }),
      ),
    );
    if (response.status === 403 || response.status === 429) {
      return yield* new GitHubReleaseFetchError({
        userMessage: "GitHub API rate limit reached. Please try again later.",
        detail: `HTTP ${response.status}`,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* new GitHubReleaseFetchError({
        userMessage: `GitHub Releases returned HTTP ${response.status}.`,
        detail: `HTTP ${response.status}`,
      });
    }

    const rawJson = yield* response.json.pipe(
      Effect.mapError(
        (error) =>
          new GitHubReleaseFetchError({
            userMessage: "Received an unreadable response from GitHub Releases.",
            detail: String(error),
          }),
      ),
    );

    return yield* decodeGitHubReleaseList(rawJson).pipe(
      Effect.mapError(
        (error) =>
          new GitHubReleaseFetchError({
            userMessage: "Received unexpected release metadata from GitHub Releases.",
            detail: String(error),
          }),
      ),
    );
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: GITHUB_REQUEST_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new GitHubReleaseFetchError({
            userMessage: "Timed out while checking GitHub Releases for updates.",
            detail: "timeout after 15s",
          }),
        ),
    }),
  );

  const checkGitHubReleases = Effect.fn("echo.updates.checkGitHubReleases")(function* (
    reason: string,
    acquisition: "acquire" | "held" = "acquire",
    allowDowngrade = false,
  ) {
    const current = yield* Ref.get(githubStateRef);
    if (!current.enabled || current.status === "disabled") {
      return { checked: false, state: current };
    }
    if (current.status === "downloading") {
      return { checked: false, state: current };
    }

    if (acquisition === "acquire" && !(yield* tryAcquireAction("check"))) {
      return { checked: false, state: yield* Ref.get(githubStateRef) };
    }

    const isBackground = isBackgroundPollReason(reason);
    const keepOfferedQuietly =
      isBackground &&
      (current.status === "available" || current.status === "downloaded") &&
      (current.availableVersion !== null || current.downloadedVersion !== null);

    return yield* Effect.gen(function* () {
      const startedAt = yield* currentIsoTimestamp;
      const minimumVersion = yield* Ref.get(releaseFloorRef);
      const buildChannel = desktopUpdateChannelOf(environment.appVersion);
      const crossing = buildChannel !== current.channel;
      if (
        crossing &&
        (!minimumVersion || desktopUpdateChannelOf(minimumVersion) !== current.channel)
      ) {
        const blocked = channelBlockedReason(buildChannel);
        const state = reduceDesktopUpdateStateOnCheckFailure(
          current,
          Option.getOrElse(
            blocked,
            () => "Review the update track switch before installing from another track.",
          ),
          startedAt,
          Option.isNone(blocked) ? { buildChannel } : undefined,
        );
        yield* setGitHubState(state);
        return { checked: true, state };
      }
      if (!keepOfferedQuietly) {
        yield* setGitHubState(reduceDesktopUpdateStateOnCheckStart(current, startedAt));
      }

      const outcome = yield* fetchGitHubReleases.pipe(Effect.result);
      const completedAt = yield* currentIsoTimestamp;

      if (outcome._tag === "Failure") {
        const error = outcome.failure;
        yield* Ref.set(lastCheckFailedRef, true);
        yield* logEchoUpdaterWarning("Echo GitHub Releases update check failed", {
          reason,
          message: error.userMessage,
          detail: error.detail,
        });
        if (keepOfferedQuietly) {
          return { checked: true, state: yield* Ref.get(githubStateRef) };
        }
        const failedState = reduceDesktopUpdateStateOnCheckFailure(
          yield* Ref.get(githubStateRef),
          error.userMessage,
          completedAt,
        );
        yield* setGitHubState(failedState);
        return { checked: true, state: failedState };
      }

      yield* Ref.set(lastCheckFailedRef, false);
      const stateBeforeApply = yield* Ref.get(githubStateRef);
      const selected = selectNewestEchoRelease(
        outcome.success,
        environment.appVersion,
        stateBeforeApply.channel,
        { minimumVersion, allowDowngrade: crossing && (allowDowngrade || keepOfferedQuietly) },
      );

      const isDebPackage = yield* Ref.get(isDebPackageRef);
      // GitHub may expose a release while its installer assets are still uploading.
      const candidates =
        selected?.newerReleases.flatMap(({ release, version }) => {
          const asset = pickEchoReleaseAsset(release, {
            platform: environment.platform,
            hostArch: environment.runtimeInfo.hostArch,
            isDebPackage,
          });
          if (!asset) return [];
          const manifestUrl = findManifestAssetUrl(
            release,
            environment.platform,
            environment.runtimeInfo.hostArch,
            stateBeforeApply.channel,
          );
          const sha256SumsUrl = findSha256SumsAssetUrl(release);
          if (!manifestUrl && !sha256SumsUrl) return [];
          return [{ release, version, asset, manifestUrl, sha256SumsUrl }];
        }) ?? [];
      const newest = candidates[0];
      if (!newest) {
        yield* Ref.set(downloadTargetRef, Option.none());
        const upToDateState = reduceDesktopUpdateStateOnNoUpdate(stateBeforeApply, completedAt);
        yield* setGitHubState(upToDateState);
        yield* logEchoUpdaterInfo("Echo is up to date", {
          reason,
          currentVersion: environment.appVersion,
          channel: stateBeforeApply.channel,
        });
        return { checked: true, state: upToDateState };
      }

      yield* Ref.set(
        downloadTargetRef,
        Option.some({
          version: newest.version,
          assetName: newest.asset.name,
          downloadUrl: newest.asset.browser_download_url,
          expectedSize: newest.asset.size && newest.asset.size > 0 ? newest.asset.size : null,
          manifestUrl: newest.manifestUrl,
          sha256SumsUrl: newest.sha256SumsUrl,
        }),
      );

      if (
        keepOfferedQuietly &&
        (current.availableVersion === newest.version ||
          current.downloadedVersion === newest.version) &&
        current.errorContext === null
      ) {
        return { checked: true, state: current };
      }

      const { releaseNotes, omittedReleaseCount } = normalizeDesktopUpdateReleaseNotes(
        candidates.map(({ release, version }) => ({
          version,
          note: release.body ?? null,
        })),
        newest.version,
        stateBeforeApply.channel,
        newest.release.published_at ?? undefined,
      );

      const availableState = reduceDesktopUpdateStateOnUpdateAvailable(
        stateBeforeApply,
        newest.version,
        completedAt,
        releaseNotes,
        omittedReleaseCount,
      );
      yield* setGitHubState(availableState);
      yield* logEchoUpdaterInfo("Echo update available on GitHub Releases", {
        reason,
        currentVersion: environment.appVersion,
        availableVersion: newest.version,
        assetName: newest.asset.name,
        releaseNoteGroups: releaseNotes.length,
      });
      return { checked: true, state: availableState };
    }).pipe(Effect.ensuring(acquisition === "acquire" ? releaseAction("check") : Effect.void));
  });

  const pollGitHubReleases = Effect.fn("echo.updates.pollGitHubReleases")(function* (
    poller: "startup" | "poll" | "resume",
  ) {
    const result = yield* checkGitHubReleases(poller);
    if (!result.checked) return;
    if (!(yield* Ref.get(lastCheckFailedRef))) return;
    yield* Effect.sleep(AUTO_UPDATE_RETRY_DELAY);
    if (yield* Ref.get(lastCheckFailedRef)) {
      yield* checkGitHubReleases(`${poller}-retry`);
    }
  });

  const forkPoller = (
    poller: "startup" | "poll" | "resume",
    schedule: (poll: Effect.Effect<void>) => Effect.Effect<unknown>,
  ) =>
    schedule(pollGitHubReleases(poller)).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.void;
        }
        return logEchoUpdaterError(`Echo GitHub update ${poller} poller failed.`, {
          poller,
          cause: String(cause),
        });
      }),
      Effect.forkScoped,
    );

  const startGitHubPollers: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
    yield* forkPoller("startup", (poll) =>
      Effect.sleep(AUTO_UPDATE_STARTUP_DELAY).pipe(Effect.andThen(poll)),
    );
    yield* forkPoller("poll", (poll) =>
      Effect.sleep(AUTO_UPDATE_POLL_INTERVAL).pipe(Effect.andThen(poll), Effect.forever),
    );
    const resumes = yield* Queue.sliding<void>(1);
    yield* powerMonitor.onSimpleEvent("resume", () => {
      Queue.offerUnsafe(resumes, undefined);
    });
    yield* forkPoller("resume", (poll) =>
      Queue.take(resumes).pipe(
        Effect.andThen(Effect.sleep(AUTO_UPDATE_STARTUP_DELAY)),
        Effect.andThen(poll),
        Effect.forever,
      ),
    );
  });

  const pruneOldCachedInstallers = (updatesDir: string, keepFileName: string) =>
    fileSystem.readDirectory(updatesDir).pipe(
      Effect.flatMap((entries) =>
        Effect.forEach(
          entries.filter((entry) => entry !== keepFileName),
          (entry) =>
            fileSystem
              .remove(environment.path.join(updatesDir, entry), { force: true })
              .pipe(Effect.ignore),
          { discard: true },
        ),
      ),
      Effect.ignore,
    );

  const downloadGitHubRelease = Effect.gen(function* () {
    const current = yield* Ref.get(githubStateRef);
    if (
      (current.status !== "available" &&
        !(current.status === "error" && current.errorContext === "download")) ||
      current.availableVersion === null
    ) {
      return { accepted: false, completed: false, state: current };
    }

    if (!(yield* tryAcquireAction("download"))) {
      return { accepted: false, completed: false, state: yield* Ref.get(githubStateRef) };
    }

    return yield* Effect.gen(function* () {
      const targetOpt = yield* Ref.get(downloadTargetRef);
      if (Option.isNone(targetOpt)) {
        const failed = reduceDesktopUpdateStateOnDownloadFailure(
          yield* Ref.get(githubStateRef),
          "No matching installer asset was found for this platform and architecture.",
        );
        yield* setGitHubState(failed);
        return { accepted: true, completed: false, state: failed };
      }

      const target = targetOpt.value;
      yield* setGitHubState(
        reduceDesktopUpdateStateOnDownloadStart(yield* Ref.get(githubStateRef)),
      );

      const updatesDir = environment.path.join(environment.baseDir, "updates");
      const safeFileName = sanitizeInstallerFileName(target.assetName);
      const finalPath = environment.path.join(updatesDir, safeFileName);
      const partPath = `${finalPath}.part`;

      const downloadFlow = Effect.scoped(
        Effect.gen(function* () {
          const expectedChecksum = yield* resolveExpectedChecksum(target);
          yield* fileSystem.makeDirectory(updatesDir, { recursive: true }).pipe(
            Effect.mapError(
              (error) =>
                new InstallerDownloadError({
                  userMessage: "Could not create the local updates cache directory.",
                  detail: String(error),
                }),
            ),
          );

          const response = yield* executeTrustedGet(target.downloadUrl, INSTALLER_DOWNLOAD_TIMEOUT);
          const contentLengthHeader = response.headers["content-length"];
          const parsedHeaderLen =
            contentLengthHeader !== undefined ? Number(contentLengthHeader) : Number.NaN;
          const totalBytes =
            Number.isFinite(parsedHeaderLen) && parsedHeaderLen > 0
              ? parsedHeaderLen
              : target.expectedSize;

          const fileHandle = yield* fileSystem.open(partPath, { flag: "w" }).pipe(
            Effect.mapError(
              (error) =>
                new InstallerDownloadError({
                  userMessage: "Could not open the temporary update file for writing.",
                  detail: String(error),
                }),
            ),
          );

          const hash = NodeCrypto.createHash(expectedChecksum.algorithm);
          let downloadedBytes = 0;
          let lastBroadcastPercent: number | null = 0;

          yield* Stream.runForEach(response.stream, (chunk) =>
            Effect.gen(function* () {
              downloadedBytes += chunk.byteLength;
              if (downloadedBytes > MAX_INSTALLER_BYTES) {
                return yield* new InstallerDownloadError({
                  userMessage: "Downloaded installer exceeded the maximum permitted size.",
                  detail: `exceeded ${MAX_INSTALLER_BYTES} bytes`,
                });
              }
              hash.update(chunk);
              yield* fileHandle.writeAll(chunk).pipe(
                Effect.mapError(
                  (error) =>
                    new InstallerDownloadError({
                      userMessage: "Could not write the downloaded update to disk.",
                      detail: String(error),
                    }),
                ),
              );

              if (totalBytes !== null && totalBytes > 0) {
                const percent = Math.min(99, (downloadedBytes / totalBytes) * 100);
                if (shouldBroadcastProgress(lastBroadcastPercent, percent)) {
                  lastBroadcastPercent = percent;
                  yield* setGitHubState(
                    reduceDesktopUpdateStateOnDownloadProgress(
                      yield* Ref.get(githubStateRef),
                      percent,
                    ),
                  );
                }
              }
            }),
          ).pipe(
            Effect.mapError((error) =>
              isInstallerDownloadError(error)
                ? error
                : new InstallerDownloadError({
                    userMessage: "The Echo update download was interrupted.",
                    detail: String(error),
                  }),
            ),
          );

          if (downloadedBytes === 0) {
            return yield* new InstallerDownloadError({
              userMessage: "Downloaded installer was empty.",
              detail: "0 bytes received",
            });
          }

          const actualDigest = hash.digest(
            expectedChecksum.algorithm === "sha512" ? "base64" : "hex",
          );
          if (!timingSafeStringEqual(actualDigest, expectedChecksum.digest)) {
            return yield* new InstallerDownloadError({
              userMessage:
                "Downloaded update failed integrity verification and was discarded. Please retry.",
              detail: `${expectedChecksum.algorithm} mismatch for ${target.assetName}`,
            });
          }

          return { downloadedBytes, checksum: expectedChecksum };
        }),
      );

      const outcome = yield* downloadFlow.pipe(
        Effect.timeoutOrElse({
          duration: INSTALLER_DOWNLOAD_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new InstallerDownloadError({
                userMessage: "Timed out while downloading the Echo update.",
                detail: "installer download did not finish in time",
              }),
            ),
        }),
        Effect.result,
      );
      if (outcome._tag === "Failure") {
        yield* fileSystem.remove(partPath, { force: true }).pipe(Effect.ignore);
        const error = outcome.failure;
        const failed = reduceDesktopUpdateStateOnDownloadFailure(
          yield* Ref.get(githubStateRef),
          error.userMessage,
        );
        yield* setGitHubState(failed);
        yield* logEchoUpdaterWarning("Echo in-app installer download failed", {
          version: target.version,
          assetName: target.assetName,
          message: error.userMessage,
          detail: error.detail,
        });
        return { accepted: true, completed: false, state: failed };
      }

      // Close happened at scope exit above; atomically promote verified installer.
      const renameOutcome = yield* fileSystem.rename(partPath, finalPath).pipe(Effect.result);
      if (renameOutcome._tag === "Failure") {
        yield* fileSystem.remove(partPath, { force: true }).pipe(Effect.ignore);
        const failed = reduceDesktopUpdateStateOnDownloadFailure(
          yield* Ref.get(githubStateRef),
          "Could not finalize the verified Echo installer on disk.",
        );
        yield* setGitHubState(failed);
        yield* logEchoUpdaterWarning("Failed to promote downloaded Echo installer", {
          detail: String(renameOutcome.failure),
        });
        return { accepted: true, completed: false, state: failed };
      }

      yield* pruneOldCachedInstallers(updatesDir, safeFileName);
      yield* Ref.set(
        downloadedInstallerRef,
        Option.some({ version: target.version, filePath: finalPath, ...outcome.success }),
      );
      const completedState = reduceDesktopUpdateStateOnDownloadComplete(
        yield* Ref.get(githubStateRef),
        target.version,
      );
      yield* setGitHubState(completedState);
      yield* logEchoUpdaterInfo("Downloaded and verified Echo installer in-app", {
        version: target.version,
        assetName: target.assetName,
        bytes: outcome.success.downloadedBytes,
        checksumAlgorithm: outcome.success.checksum.algorithm,
      });
      return { accepted: true, completed: true, state: completedState };
    }).pipe(Effect.ensuring(releaseAction("download")));
  });

  const installGitHubRelease = Effect.fn("echo.updates.installGitHubRelease")(function* (
    expectedVersion?: string,
  ) {
    const current = yield* Ref.get(githubStateRef);
    const downloadedOpt = yield* Ref.get(downloadedInstallerRef);
    if (
      Option.isNone(downloadedOpt) ||
      current.downloadedVersion === null ||
      (expectedVersion !== undefined && current.downloadedVersion !== expectedVersion)
    ) {
      return { accepted: false, completed: false, failed: false, state: current };
    }

    if (!(yield* tryAcquireAction("install"))) {
      return {
        accepted: false,
        completed: false,
        failed: false,
        state: yield* Ref.get(githubStateRef),
      };
    }

    return yield* Effect.gen(function* () {
      const record = downloadedOpt.value;
      // The cache can change between download and install. Recheck the original digest
      // without trusting new metadata or loading a large installer into memory.
      const hash = NodeCrypto.createHash(record.checksum.algorithm);
      let bytes = 0;
      const verified = yield* Stream.runForEach(
        fileSystem.stream(record.filePath, { bytesToRead: record.downloadedBytes + 1 }),
        (chunk) =>
          Effect.sync(() => {
            bytes += chunk.byteLength;
            hash.update(chunk);
          }),
      ).pipe(
        Effect.map(
          () =>
            bytes === record.downloadedBytes &&
            timingSafeStringEqual(
              hash.digest(record.checksum.algorithm === "sha512" ? "base64" : "hex"),
              record.checksum.digest,
            ),
        ),
        Effect.orElseSucceed(() => false),
      );
      if (!verified) {
        yield* Ref.set(downloadedInstallerRef, Option.none());
        const lostState = reduceDesktopUpdateStateOnDownloadLost(yield* Ref.get(githubStateRef));
        yield* setGitHubState(lostState);
        yield* logEchoUpdaterWarning(
          "Downloaded Echo installer is missing or changed before install",
          {
            version: record.version,
          },
        );
        return { accepted: false, completed: false, failed: false, state: lostState };
      }

      const openError = yield* openLocalPath(record.filePath);
      if (openError.trim().length > 0) {
        const failed = reduceDesktopUpdateStateOnInstallFailure(
          yield* Ref.get(githubStateRef),
          `Could not open the downloaded installer: ${openError.trim()}`,
        );
        yield* setGitHubState(failed);
        yield* logEchoUpdaterWarning("Failed to open downloaded Echo installer", {
          version: record.version,
          error: openError.trim(),
        });
        return { accepted: true, completed: false, failed: true, state: failed };
      }

      yield* logEchoUpdaterInfo("Opened verified Echo installer locally", {
        version: record.version,
      });
      // Return completed: true so renderer installDesktopUpdate() resolves cleanly when mounting
      // a verified macOS DMG in Finder rather than waiting indefinitely for an app exit.
      return {
        accepted: true,
        completed: true,
        failed: false,
        state: yield* Ref.get(githubStateRef),
      };
    }).pipe(Effect.ensuring(releaseAction("install")));
  });

  const canUseEchoInAppMode = (): boolean => {
    if (policy.mode === "off") return false;
    if (policy.feedUrl !== undefined) return false;
    if (config.disableAutoUpdate) return false;
    if (config.mockUpdates) return false;
    if (options.forceGitHubMode === true) return true;
    return environment.isPackaged && !environment.isDevelopment;
  };

  const shouldActivateMissingFeedFallback = (upstreamDisabled: Option.Option<string>): boolean => {
    if (Option.isNone(upstreamDisabled)) return false;
    if (!canUseEchoInAppMode()) return false;
    // Respect upstream's explicit Linux tarball / non-AppImage/non-deb guard when a feed IS present.
    return upstreamDisabled.value.toLowerCase().includes("no update feed");
  };

  const activateEchoInAppMode = Effect.fn("echo.updates.activateEchoInAppMode")(function* (
    modeReason: "unsigned-macos" | "missing-feed" | "forced",
  ) {
    const settings = yield* desktopSettings.get;
    const isDebPackage = yield* detectDebPackage;
    yield* Ref.set(isDebPackageRef, isDebPackage);
    yield* Ref.set(githubModeRef, true);
    const baseState = makeBaseGitHubState(settings.updateChannel);
    // A policy-blocked Nightly track still permits a reviewed switch back to Stable.
    yield* Ref.set(desktopState.canInstallUpdates, true);
    yield* setGitHubState(baseState);

    yield* logEchoUpdaterInfo("using Echo in-app verified GitHub Releases updater", {
      modeReason,
      currentVersion: environment.appVersion,
      platform: environment.platform,
      hostArch: environment.runtimeInfo.hostArch,
      isDebPackage,
      channel: settings.updateChannel,
    });

    yield* startGitHubPollers;
  });

  return DesktopUpdates.DesktopUpdates.of({
    getState: Ref.get(githubModeRef).pipe(
      Effect.flatMap((isGitHub) => (isGitHub ? Ref.get(githubStateRef) : upstream.getState)),
    ),
    isActionActive: Ref.get(githubModeRef).pipe(
      Effect.flatMap((isGitHub) =>
        isGitHub
          ? Ref.get(activeActionRef).pipe(Effect.map(Option.isSome))
          : upstream.isActionActive,
      ),
    ),
    isInstallActive: Ref.get(githubModeRef).pipe(
      Effect.flatMap((isGitHub) =>
        isGitHub
          ? Ref.get(activeActionRef).pipe(
              Effect.map((action) => Option.isSome(action) && action.value === "install"),
            )
          : upstream.isInstallActive,
      ),
    ),
    subscribe: stateMutex.withPermits(1)(
      Effect.gen(function* () {
        const isGitHub = yield* Ref.get(githubModeRef);
        const githubSubscription = yield* PubSub.subscribe(githubStateChanges);
        if (isGitHub) {
          return {
            latest: yield* Ref.get(githubStateRef),
            changes: Stream.fromSubscription(githubSubscription),
          };
        }
        const upstreamSubscription = yield* upstream.subscribe;
        return {
          latest: upstreamSubscription.latest,
          changes: Stream.merge(
            upstreamSubscription.changes,
            Stream.fromSubscription(githubSubscription),
          ),
        };
      }),
    ),
    emitState: Ref.get(githubModeRef).pipe(
      Effect.flatMap((isGitHub) => (isGitHub ? emitGitHubState : upstream.emitState)),
    ),
    disabledReason: Ref.get(githubModeRef).pipe(
      Effect.flatMap((isGitHub) =>
        isGitHub
          ? Ref.get(githubStateRef).pipe(Effect.map((state) => channelBlockedReason(state.channel)))
          : upstream.disabledReason,
      ),
    ),
    configure: Effect.gen(function* () {
      const isUnsignedMac = (yield* detectUnsignedMacMarker) && canUseEchoInAppMode();
      if (isUnsignedMac || (options.forceGitHubMode === true && canUseEchoInAppMode())) {
        // Skip upstream.configure so Squirrel.Mac never runs on an ad-hoc unsigned macOS bundle
        // and no duplicate upstream update pollers compete on UPDATE_STATE_CHANNEL.
        yield* activateEchoInAppMode(isUnsignedMac ? "unsigned-macos" : "forced");
        return;
      }

      yield* upstream.configure;
      const upstreamDisabled = yield* upstream.disabledReason;
      if (!shouldActivateMissingFeedFallback(upstreamDisabled)) {
        return;
      }

      yield* activateEchoInAppMode("missing-feed");
    }).pipe(Effect.withSpan("echo.updates.configure")),
    setChannel: Effect.fn("echo.updates.setChannel")(function* (nextChannel, setOptions) {
      if (!(yield* Ref.get(githubModeRef))) {
        return yield* upstream.setChannel(nextChannel, setOptions);
      }

      const blocked = channelBlockedReason(nextChannel);
      if (Option.isSome(blocked)) {
        return yield* new DesktopUpdates.DesktopUpdateChannelManagedError({
          channel: nextChannel,
          policyMessage: policy.message ?? "Your administrator manages Echo updates.",
        });
      }

      if (!(yield* tryAcquireAction("channel"))) {
        const active = yield* Ref.get(activeActionRef);
        return yield* new DesktopUpdates.DesktopUpdateActionInProgressError({
          action: Option.getOrElse(active, () => "check" as const),
          requestedChannel: nextChannel,
        });
      }

      return yield* Effect.gen(function* () {
        yield* desktopSettings.setUpdateChannel(nextChannel).pipe(
          Effect.mapError(
            (cause) =>
              new DesktopUpdates.DesktopUpdateChannelPersistenceError({
                channel: nextChannel,
                cause,
              }),
          ),
        );
        yield* Ref.set(downloadTargetRef, Option.none());
        yield* Ref.set(downloadedInstallerRef, Option.none());
        const minimum = setOptions?.minimumVersion;
        yield* Ref.set(
          releaseFloorRef,
          minimum ? (normalizeReleaseVersion(minimum) ?? undefined) : undefined,
        );
        yield* setGitHubState(makeBaseGitHubState(nextChannel));
        const checked = yield* checkGitHubReleases("channel-change", "held", true);
        return checked.state;
      }).pipe(Effect.ensuring(releaseAction("channel")));
    }),
    check: Effect.fn("echo.updates.check")(function* (reason, checkOptions) {
      if (!(yield* Ref.get(githubModeRef))) {
        return yield* upstream.check(reason, checkOptions);
      }
      return yield* checkGitHubReleases(reason, "acquire", checkOptions?.allowDowngrade === true);
    }),
    download: Ref.get(githubModeRef).pipe(
      Effect.flatMap((isGitHub) => (isGitHub ? downloadGitHubRelease : upstream.download)),
    ),
    install: Ref.get(githubModeRef).pipe(
      Effect.flatMap((isGitHub) =>
        isGitHub
          ? installGitHubRelease().pipe(
              Effect.map(({ accepted, completed, state }) => ({ accepted, completed, state })),
            )
          : upstream.install,
      ),
    ),
    installPrepared: Effect.fn("echo.updates.installPrepared")(function* (expectedVersion) {
      if (!(yield* Ref.get(githubModeRef))) {
        return yield* upstream.installPrepared(expectedVersion);
      }
      return yield* installGitHubRelease(expectedVersion);
    }),
  });
});

export const decorate = <E, R>(
  upstreamLayer: Layer.Layer<DesktopUpdates.DesktopUpdates, E, R>,
  options?: EchoGitHubUpdatesOptions,
) => Layer.effect(DesktopUpdates.DesktopUpdates, make(options)).pipe(Layer.provide(upstreamLayer));
