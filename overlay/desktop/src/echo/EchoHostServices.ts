// oxlint-disable effecttsgo/node-builtin-import -- Desktop service launch paths, ACLs and OS login integration.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";
import * as Schema from "effect/Schema";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Mac from "effect/crypto/Mac";
import * as Hex from "effect/encoding/Hex";
import * as Net from "@t3tools/shared/Net";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as Pool from "../backend/DesktopBackendPool.ts";
import type { DesktopBackendStartConfig } from "../backend/DesktopBackendManager.ts";
import {
  atomicWrite,
  audit,
  hostPaths,
  loginEnabled,
  readHostName,
  readRegistry,
  readVerifiedHost,
  saveRegistry,
  type Host,
  type Registry,
} from "./EchoHostRegistry.ts";
import { echoHostBackendId } from "./EchoHostTarget.ts";
import { registerHostWindows } from "./EchoHostWindow.ts";

export function openedAtLogin() {
  return (
    process.argv.includes("--echo-login") ||
    (process.platform === "darwin" &&
      Electron.app?.isPackaged &&
      Electron.app.getLoginItemSettings().wasOpenedAtLogin)
  );
}

// Electron's environment also contains app state, preload flags and potentially API keys.
// Keep discovery paths explicit. A missing provider override must stay absent so the
// native driver and CLI both choose their normal OS defaults.
const runtimeKeys = new Set([
  "PATH",
  "PATHEXT",
  // The standalone Codex installer checks OS before updating on Windows.
  "OS",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TERM",
  "PROCESSOR_ARCHITECTURE",
]);
const profileKeys = new Set([
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "CURSOR_CONFIG_DIR",
  "CURSOR_DATA_DIR",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_DATA_DIR",
  "FX_HOME",
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
  "GROK_HOME",
  "MUSE_HOME",
  "ANTIGRAVITY_DATA_DIR",
]);

export function hostEnvironment(
  dir: string,
  host: Host,
  parent: NodeJS.ProcessEnv,
): Record<string, string> {
  const paths = hostPaths(dir, host);
  const home = NodePath.join(paths.home, "profile");
  const tmp = NodePath.join(home, "tmp");
  const system = host.agentProfile === "system";
  const inherited: Record<string, string> = {};
  for (const [key, value] of Object.entries(parent)) {
    const name = key.toUpperCase();
    if (value !== undefined && (runtimeKeys.has(name) || (system && profileKeys.has(name)))) {
      inherited[key] = value;
    }
  }
  return {
    ...inherited,
    ...(!system && {
      ECHO_WORKSPACE_PROFILE: "1",
      HOME: home,
      USERPROFILE: home,
      APPDATA: NodePath.join(home, "AppData", "Roaming"),
      LOCALAPPDATA: NodePath.join(home, "AppData", "Local"),
      XDG_CONFIG_HOME: NodePath.join(home, ".config"),
      XDG_CACHE_HOME: NodePath.join(home, ".cache"),
      XDG_DATA_HOME: NodePath.join(home, ".local", "share"),
      XDG_STATE_HOME: NodePath.join(home, ".local", "state"),
      CODEX_HOME: NodePath.join(home, ".codex"),
      CLAUDE_CONFIG_DIR: NodePath.join(home, ".claude"),
    }),
    TMP: tmp,
    TEMP: tmp,
    TMPDIR: tmp,
    T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1",
    T3CODE_HOME: paths.t3Home,
    T3CODE_ENVIRONMENT_LABEL: host.name,
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
    T3CODE_DESKTOP_HOST_SCOPE: host.id,
    ECHO_HOME: paths.echoHome,
    ECHO_MASTER_NAME: host.name,
    ECHO_ENABLED: "1",
    ELECTRON_RUN_AS_NODE: "1",
  };
}

export const buildHostConfig = Effect.fn("echo.hosts.buildConfig")(function* (
  host: Host,
  environment: Pick<
    DesktopEnvironment.DesktopEnvironment["Service"],
    "stateDir" | "isPackaged" | "compileCachePath" | "backendEntryPath"
  >,
  parent: NodeJS.ProcessEnv,
) {
  const dir = environment.stateDir;
  const paths = hostPaths(dir, host);
  const net = yield* Net.NetService;
  const port = yield* net.reserveLoopbackPort("127.0.0.1");
  const random = yield* SecureRandom.SecureRandom;
  const secret = Hex.encode(yield* random.randomBytes(32));
  const mac = yield* Mac.Mac;
  const currentBootstrapToken = Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => currentDesktopBootstrapToken(secret, now)),
    Effect.provideService(Mac.Mac, mac),
  );
  const token = yield* currentBootstrapToken;
  // Port reservation can yield while a profile is moved or replaced.
  const verified = readVerifiedHost(dir, host.id);
  if (!verified?.running || verified.archived || verified.agentProfile !== host.agentProfile) {
    return yield* new WorkspaceUnavailable({ message: "Workspace unavailable." });
  }
  const env = hostEnvironment(dir, verified, parent);
  const profile = NodePath.join(paths.home, "profile");
  NodeFS.mkdirSync(env.TMP!, { recursive: true, mode: 0o700 });
  if (verified.agentProfile !== "system") {
    // Codex rejects an explicit CODEX_HOME that does not exist, even during its first probe.
    for (const folder of [
      env.LOCALAPPDATA!,
      env.APPDATA!,
      env.CODEX_HOME!,
      env.CLAUDE_CONFIG_DIR!,
    ]) {
      NodeFS.mkdirSync(folder, { recursive: true, mode: 0o700 });
    }
  }
  const config: DesktopBackendStartConfig = {
    executablePath: process.execPath,
    args: [
      ...(environment.isPackaged ? ["--require", environment.compileCachePath] : []),
      environment.backendEntryPath,
      "--bootstrap-fd",
      "3",
    ],
    entryPath: environment.backendEntryPath,
    cwd: profile,
    env,
    extendEnv: false,
    bootstrap: {
      mode: "desktop",
      noBrowser: true,
      port,
      host: "127.0.0.1",
      t3Home: paths.t3Home,
      desktopBootstrapToken: token,
      desktopBootstrapSecret: secret,
      shellEnvironmentPrepared: true,
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
      desktopTelemetryFd: 4,
      desktopTelemetryControlFd: 5,
      // T3's Electron browser host attaches only to the primary environment.
      // Secondary hosts use the native streamed preview from the first open.
    },
    bootstrapDelivery: "fd3",
    currentBootstrapToken,
    httpBaseUrl: new URL("http://127.0.0.1:" + port),
    captureOutput: true,
    preflightFailure: Option.none(),
  };
  return config;
});

const registerAndStartHost = Effect.fn("echo.hosts.registerAndStart")(function* (
  verified: Host,
  environment: Pick<
    DesktopEnvironment.DesktopEnvironment["Service"],
    "stateDir" | "isPackaged" | "compileCachePath" | "backendEntryPath"
  >,
  pool: Pool.DesktopBackendPool["Service"],
) {
  const id = echoHostBackendId(verified.id);
  const dir = environment.stateDir;
  const paths = hostPaths(dir, verified);
  const config = yield* buildHostConfig(verified, environment, process.env);
  const currentName = () => readHostName(dir, verified.id) ?? verified.name;
  const instance = yield* pool.register({
    id,
    label: Effect.sync(currentName),
    configResolve: Effect.sync(() => {
      const current = readVerifiedHost(dir, verified.id);
      if (!current?.running || current.archived || current.agentProfile !== verified.agentProfile) {
        return {
          ...config,
          preflightFailure: Option.some({ fatal: true, reason: "Workspace unavailable." }),
        };
      }
      return { ...config, env: { ...config.env, ECHO_MASTER_NAME: current.name } };
    }),
    onReady: () =>
      Effect.sync(() => {
        if (!readVerifiedHost(dir, verified.id)?.running) return;
        const initialized = NodePath.join(paths.home, "initialized");
        if (!NodeFS.existsSync(initialized) && NodeFS.existsSync(paths.database)) {
          NodeFS.writeFileSync(initialized, verified.id, { mode: 0o600 });
        }
        audit(dir, "started", verified.id);
      }),
    onStateDirOwned: () => Effect.sync(() => audit(dir, "already-owned", verified.id)),
    onStartupFailure: () => Effect.sync(() => audit(dir, "start-failed", verified.id)),
  });
  yield* instance.start;
});

export const startHost = Effect.fn("echo.hosts.start")(function* (host: Host) {
  if (host.primary || host.archived || !host.running) return;
  const pool = yield* Pool.DesktopBackendPool;
  const id = echoHostBackendId(host.id);
  const existing = yield* pool.get(id);
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const dir = environment.stateDir;
  // Preparing a launch creates profile folders, so decide from the verified registry and not
  // from the caller's copy: a missing or unverified home is never prepared or started.
  const verified = readVerifiedHost(dir, host.id);
  if (!verified?.running || verified.archived || verified.primary) return;
  // Even an existing pool entry must still refer to the registered workspace.
  if (Option.isSome(existing)) return yield* existing.value.start;
  yield* registerAndStartHost(verified, environment, pool);
});

export const stopHost = Effect.fn("echo.hosts.stop")(function* (host: Host) {
  const pool = yield* Pool.DesktopBackendPool;
  yield* pool.unregister(echoHostBackendId(host.id));
});

export const startEchoHosts = Effect.gen(function* () {
  yield* registerHostWindows;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const registry = readRegistry(environment.stateDir);
  const hosts = (registry?.hosts ?? []).filter(
    (host) => !host.primary && !host.archived && host.running,
  );
  if (hosts.length === 0) return;
  const pool = yield* Pool.DesktopBackendPool;
  yield* Effect.forEach(
    hosts,
    (host) =>
      pool.get(echoHostBackendId(host.id)).pipe(
        Effect.flatMap((existing) =>
          Option.isSome(existing)
            ? existing.value.start
            : registerAndStartHost(host, environment, pool),
        ),
        Effect.catchCause(() =>
          Effect.logWarning("Local workspace unavailable", { host: host.id }),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
});

type LoginEnvironment = Pick<
  DesktopEnvironment.DesktopEnvironment["Service"],
  "isPackaged" | "platform" | "homeDirectory" | "stateDir"
>;

/** One OS entry starts just the explicitly opted-in services, including a worker without a Master. */
export function setLogin(
  environment: LoginEnvironment,
  enabled: boolean,
  system = {
    env: process.env,
    executable: process.execPath,
    register: (settings: Electron.Settings) => Electron.app.setLoginItemSettings(settings),
  },
) {
  if (!environment.isPackaged) {
    if (enabled) throw new Error("Start at sign-in is available in installed builds.");
    return;
  }
  if (environment.platform === "linux") {
    const config =
      system.env.XDG_CONFIG_HOME || NodePath.join(environment.homeDirectory, ".config");
    if (!NodePath.isAbsolute(config))
      throw new Error("Start at sign-in requires an absolute config directory.");
    const folder = NodePath.join(config, "autostart");
    const file = NodePath.join(folder, "echo-desktop.desktop");
    if (!enabled) return NodeFS.rmSync(file, { force: true });
    const executable = system.env.APPIMAGE || system.executable;
    if (!NodePath.isAbsolute(executable) || /[\r\n]/u.test(executable))
      throw new Error("Invalid desktop executable path.");
    // Desktop Entry string unescaping happens before Exec argument parsing.
    const escaped = executable
      .replace(/["\\$`]/gu, "\\$&")
      .replaceAll("\\", "\\\\")
      .replaceAll("%", "%%");
    NodeFS.mkdirSync(folder, { recursive: true, mode: 0o700 });
    atomicWrite(
      file,
      '[Desktop Entry]\nType=Application\nName=Echo\nExec="' + escaped + '" --echo-login\n',
    );
  } else {
    system.register(
      environment.platform === "win32"
        ? { openAtLogin: enabled, args: ["--echo-login"] }
        : { openAtLogin: enabled },
    );
  }
}

export function commitServiceChange(
  environment: LoginEnvironment,
  current: Registry,
  next: Registry,
  register = (enabled: boolean) => setLogin(environment, enabled),
) {
  const changed = loginEnabled(current) !== loginEnabled(next);
  if (changed) register(loginEnabled(next));
  try {
    saveRegistry(environment.stateDir, next);
  } catch (error) {
    if (changed) register(loginEnabled(current));
    throw error;
  }
}

class WorkspaceUnavailable extends Schema.TaggedError<WorkspaceUnavailable>()(
  "WorkspaceUnavailable",
  { message: Schema.String },
) {}
