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
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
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
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "./updateMachine.ts";

export const ECHO_GITHUB_REPOSITORY = "rodolphebarbanneau/echo";
export const ECHO_GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${ECHO_GITHUB_REPOSITORY}/releases?per_page=15`;
export const ECHO_GITHUB_RELEASES_PAGE_URL = `https://github.com/${ECHO_GITHUB_REPOSITORY}/releases`;

const GITHUB_REQUEST_TIMEOUT = Duration.seconds(15);
const AUTO_UPDATE_STARTUP_DELAY = "15 seconds";
const AUTO_UPDATE_POLL_INTERVAL = "1 hour";
const AUTO_UPDATE_RETRY_DELAY = "2 minutes";

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

const ECHO_RELEASES_PATH_PREFIX = `/${ECHO_GITHUB_REPOSITORY}/releases/`;

const GitHubReleaseAssetSchema = Schema.Struct({
  name: Schema.String,
  browser_download_url: Schema.String,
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
): SelectedEchoRelease | null {
  const seenVersions = new Set<string>();
  const candidates: Array<{ readonly release: EchoGitHubRelease; readonly version: string }> = [];

  for (const release of releases) {
    if (release.draft === true) continue;
    const version = normalizeReleaseVersion(release.tag_name);
    if (version === null) continue;
    if (desktopUpdateChannelOf(version) !== channel) continue;
    if (compareSemverVersions(version, currentVersion) <= 0) continue;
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

function findTrustedAssetUrl(
  assets: ReadonlyArray<EchoGitHubReleaseAsset>,
  predicate: (lowerName: string) => boolean,
): string | null {
  for (const asset of assets) {
    const lowerName = asset.name.toLowerCase();
    if (lowerName.endsWith(".blockmap")) continue;
    if (!predicate(lowerName)) continue;
    if (isTrustedEchoDownloadUrl(asset.browser_download_url)) {
      return asset.browser_download_url;
    }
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
  const assets = release.assets ?? [];
  let matchedUrl: string | null = null;

  if (target.platform === "win32") {
    matchedUrl =
      findTrustedAssetUrl(assets, (name) => name.endsWith("-x64.exe")) ??
      findTrustedAssetUrl(assets, (name) => name.endsWith(".exe"));
  } else if (target.platform === "darwin") {
    if (target.hostArch === "arm64") {
      matchedUrl =
        findTrustedAssetUrl(assets, (name) => name.endsWith("-arm64.dmg")) ??
        findTrustedAssetUrl(
          assets,
          (name) => name.endsWith(".dmg") && !name.includes("-x64.dmg"),
        );
    } else if (target.hostArch === "x64") {
      matchedUrl =
        findTrustedAssetUrl(assets, (name) => name.endsWith("-x64.dmg")) ??
        findTrustedAssetUrl(
          assets,
          (name) => name.endsWith(".dmg") && !name.includes("-arm64.dmg"),
        );
    } else {
      matchedUrl = findTrustedAssetUrl(assets, (name) => name.endsWith(".dmg"));
    }
  } else if (target.platform === "linux") {
    const isArm64 = target.hostArch === "arm64";
    const matchesArch = (name: string) =>
      isArm64
        ? name.includes("arm64") || name.includes("aarch64")
        : name.includes("x86_64") || name.includes("amd64") || name.includes("x64");

    if (target.isDebPackage) {
      matchedUrl =
        findTrustedAssetUrl(assets, (name) => name.endsWith(".deb") && matchesArch(name)) ??
        findTrustedAssetUrl(assets, (name) => name.endsWith(".deb"));
    } else {
      matchedUrl =
        findTrustedAssetUrl(assets, (name) => name.endsWith(".appimage") && matchesArch(name)) ??
        findTrustedAssetUrl(assets, (name) => name.endsWith(".appimage"));
    }
  }

  if (matchedUrl !== null) {
    return matchedUrl;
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

class GitHubReleaseFetchError extends Schema.TaggedError<GitHubReleaseFetchError>()(
  "GitHubReleaseFetchError",
  {
    userMessage: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.userMessage;
  }
}

const isBackgroundPollReason = (reason: string): boolean =>
  reason === "startup" ||
  reason === "poll" ||
  reason === "resume" ||
  reason.endsWith("-retry");

/** @public */
export const make = Effect.fn("echo.updates.make")(function* (
  options: EchoGitHubUpdatesOptions = {},
) {
    const upstream = yield* DesktopUpdates.DesktopUpdates;
    const config = yield* DesktopConfig.DesktopConfig;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const policy = yield* DesktopUpdatePolicy.DesktopUpdatePolicy;
    const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
    const shell = yield* ElectronShell.ElectronShell;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const fileSystem = yield* FileSystem.FileSystem;
    const httpClient = yield* HttpClient.HttpClient;

    const releasesApiUrl = options.releasesApiUrl ?? ECHO_GITHUB_RELEASES_API_URL;
    const githubModeRef = yield* Ref.make(false);
    const isDebPackageRef = yield* Ref.make(false);
    const activeActionRef = yield* Ref.make<Option.Option<"check" | "download" | "channel">>(
      Option.none(),
    );
    const lastCheckFailedRef = yield* Ref.make(false);
    const downloadUrlRef = yield* Ref.make<Option.Option<string>>(Option.none());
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

    const tryAcquireAction = (action: "check" | "download" | "channel"): Effect.Effect<boolean> =>
      Ref.modify(activeActionRef, (current) =>
        Option.isNone(current)
          ? ([true, Option.some(action)] as const)
          : ([false, current] as const),
      );

    const releaseAction = (action: "check" | "download" | "channel"): Effect.Effect<void> =>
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

    const fetchGitHubReleases = Effect.gen(function* () {
      const request = HttpClientRequest.get(releasesApiUrl).pipe(
        HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
        HttpClientRequest.setHeader("User-Agent", `Echo/${environment.appVersion}`),
        HttpClientRequest.setHeader("X-GitHub-Api-Version", "2022-11-28"),
      );

      const responseOption = yield* httpClient.execute(request).pipe(
        Effect.mapError(
          (error) =>
            new GitHubReleaseFetchError({
              userMessage: "Could not reach GitHub Releases to check for updates.",
              detail: String(error),
            }),
        ),
        Effect.timeoutOption(GITHUB_REQUEST_TIMEOUT),
      );

      if (Option.isNone(responseOption)) {
        return yield* new GitHubReleaseFetchError({
          userMessage: "Timed out while checking GitHub Releases for updates.",
          detail: "timeout after 15s",
        });
      }

      const response = responseOption.value;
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
    }).pipe(Effect.scoped);

    const checkGitHubReleases = Effect.fn("echo.updates.checkGitHubReleases")(function* (
      reason: string,
      acquisition: "acquire" | "held" = "acquire",
    ) {
      const current = yield* Ref.get(githubStateRef);
      if (!current.enabled || current.status === "disabled") {
        return { checked: false, state: current };
      }

      if (acquisition === "acquire" && !(yield* tryAcquireAction("check"))) {
        return { checked: false, state: yield* Ref.get(githubStateRef) };
      }

      const isBackground = isBackgroundPollReason(reason);
      const keepOfferedQuietly =
        isBackground && current.status === "available" && current.availableVersion !== null;

      return yield* Effect.gen(function* () {
        const startedAt = yield* currentIsoTimestamp;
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
        );

        if (selected === null) {
          yield* Ref.set(downloadUrlRef, Option.none());
          const upToDateState = reduceDesktopUpdateStateOnNoUpdate(stateBeforeApply, completedAt);
          yield* setGitHubState(upToDateState);
          yield* logEchoUpdaterInfo("Echo is up to date", {
            reason,
            currentVersion: environment.appVersion,
            channel: stateBeforeApply.channel,
          });
          return { checked: true, state: upToDateState };
        }

        const isDebPackage = yield* Ref.get(isDebPackageRef);
        const downloadUrl = pickEchoReleaseDownloadUrl(selected.newest.release, {
          platform: environment.platform,
          hostArch: environment.runtimeInfo.hostArch,
          isDebPackage,
        });
        yield* Ref.set(downloadUrlRef, Option.some(downloadUrl));

        if (
          keepOfferedQuietly &&
          current.availableVersion === selected.newest.version &&
          current.errorContext === null
        ) {
          return { checked: true, state: current };
        }

        const { releaseNotes, omittedReleaseCount } = normalizeDesktopUpdateReleaseNotes(
          selected.newerReleases.map(({ release, version }) => ({
            version,
            note: release.body ?? null,
          })),
          selected.newest.version,
          stateBeforeApply.channel,
          selected.newest.release.published_at ?? undefined,
        );

        const availableState = reduceDesktopUpdateStateOnUpdateAvailable(
          stateBeforeApply,
          selected.newest.version,
          completedAt,
          releaseNotes,
          omittedReleaseCount,
        );
        yield* setGitHubState(availableState);
        yield* logEchoUpdaterInfo("Echo update available on GitHub Releases", {
          reason,
          currentVersion: environment.appVersion,
          availableVersion: selected.newest.version,
          releaseNoteGroups: releaseNotes.length,
        });
        return { checked: true, state: availableState };
      }).pipe(
        Effect.ensuring(acquisition === "acquire" ? releaseAction("check") : Effect.void),
      );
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
        const cachedUrl = yield* Ref.get(downloadUrlRef);
        const fallbackTagUrl = `${ECHO_GITHUB_RELEASES_PAGE_URL}/tag/v${encodeURIComponent(current.availableVersion!)}`;
        const targetUrl =
          Option.isSome(cachedUrl) && isTrustedEchoDownloadUrl(cachedUrl.value)
            ? cachedUrl.value
            : isTrustedEchoDownloadUrl(fallbackTagUrl)
              ? fallbackTagUrl
              : ECHO_GITHUB_RELEASES_PAGE_URL;

        const opened = yield* shell.openExternal(targetUrl);
        if (!opened) {
          const failed = reduceDesktopUpdateStateOnDownloadFailure(
            yield* Ref.get(githubStateRef),
            "Could not open the Echo release download URL.",
          );
          yield* setGitHubState(failed);
          yield* logEchoUpdaterWarning("failed to open Echo release download URL");
          return { accepted: true, completed: false, state: failed };
        }

        const latest = yield* Ref.get(githubStateRef);
        if (latest.errorContext === "download" || latest.message !== null) {
          const cleared: DesktopUpdateState = {
            ...latest,
            status: "available",
            message: null,
            errorContext: null,
            canRetry: false,
          };
          yield* setGitHubState(cleared);
          return { accepted: true, completed: false, state: cleared };
        }

        yield* logEchoUpdaterInfo("opened Echo release download URL", {
          version: latest.availableVersion,
        });
        return { accepted: true, completed: false, state: latest };
      }).pipe(Effect.ensuring(releaseAction("download")));
    });

    const shouldActivateGitHubMode = (upstreamDisabled: Option.Option<string>): boolean => {
      if (Option.isNone(upstreamDisabled)) return false;
      if (policy.mode === "off") return false;
      if (policy.feedUrl !== undefined) return false;
      if (config.disableAutoUpdate) return false;
      if (config.mockUpdates) return false;
      if (options.forceGitHubMode === true) return true;
      return environment.isPackaged && !environment.isDevelopment;
    };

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
        Effect.flatMap((isGitHub) => (isGitHub ? Effect.succeed(false) : upstream.isInstallActive)),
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
            ? Ref.get(githubStateRef).pipe(
                Effect.map((state) => channelBlockedReason(state.channel)),
              )
            : upstream.disabledReason,
        ),
      ),
      configure: Effect.gen(function* () {
        yield* upstream.configure;
        const upstreamDisabled = yield* upstream.disabledReason;
        if (!shouldActivateGitHubMode(upstreamDisabled)) {
          return;
        }

        const settings = yield* desktopSettings.get;
        const isDebPackage = yield* detectDebPackage;
        yield* Ref.set(isDebPackageRef, isDebPackage);
        yield* Ref.set(githubModeRef, true);
        yield* setGitHubState(makeBaseGitHubState(settings.updateChannel));

        yield* logEchoUpdaterInfo("using Echo GitHub Releases updater", {
          currentVersion: environment.appVersion,
          platform: environment.platform,
          hostArch: environment.runtimeInfo.hostArch,
          isDebPackage,
          channel: settings.updateChannel,
        });

        yield* startGitHubPollers;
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
          yield* Ref.set(downloadUrlRef, Option.none());
          yield* setGitHubState(makeBaseGitHubState(nextChannel));
          const checked = yield* checkGitHubReleases("channel-change", "held");
          return checked.state;
        }).pipe(Effect.ensuring(releaseAction("channel")));
      }),
      check: Effect.fn("echo.updates.check")(function* (reason, checkOptions) {
        if (!(yield* Ref.get(githubModeRef))) {
          return yield* upstream.check(reason, checkOptions);
        }
        return yield* checkGitHubReleases(reason);
      }),
      download: Ref.get(githubModeRef).pipe(
        Effect.flatMap((isGitHub) => (isGitHub ? downloadGitHubRelease : upstream.download)),
      ),
      install: Ref.get(githubModeRef).pipe(
        Effect.flatMap((isGitHub) =>
          isGitHub
            ? Ref.get(githubStateRef).pipe(
                Effect.map((state) => ({ accepted: false, completed: false, state })),
              )
            : upstream.install,
        ),
      ),
      installPrepared: Effect.fn("echo.updates.installPrepared")(function* (expectedVersion) {
        if (!(yield* Ref.get(githubModeRef))) {
          return yield* upstream.installPrepared(expectedVersion);
        }
        return {
          accepted: false,
          completed: false,
          failed: false,
          state: yield* Ref.get(githubStateRef),
        };
      }),
    });
  });

export const decorate = <E, R>(
  upstreamLayer: Layer.Layer<DesktopUpdates.DesktopUpdates, E, R>,
  options?: EchoGitHubUpdatesOptions,
) =>
  Layer.effect(DesktopUpdates.DesktopUpdates, make(options)).pipe(Layer.provide(upstreamLayer));
