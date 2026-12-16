// Desktop IPC is shared with native T3 settings. Serialize writes so two windows cannot
// start a service while the other is making or restoring a stopped-host snapshot.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../app/DesktopLifecycle.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../ipc/DesktopIpc.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import {
  HostActionSchema,
  HostStatusSchema,
  audit,
  createHost,
  homeState,
  hostStatus,
  initializeRegistry,
  missingHomeMessage,
  primaryRole,
  readRegistry,
  repairRegistry,
  requireRegistry,
  withWorker,
  updateHost,
  type HostAction,
} from "./EchoHostRegistry.ts";
import {
  commitServiceChange,
  openedAtLogin,
  setLogin,
  startHost,
  stopHost,
} from "./EchoHostServices.ts";
import { snapshotHost } from "./EchoHostBackup.ts";
import { registerWindowIpc } from "./EchoWindowPrompts.ts";

class HostOperationError extends Schema.TaggedError<HostOperationError>()(
  "EchoHostOperationError",
  {
    message: Schema.String,
  },
) {}
const failure = (message: string) => new HostOperationError({ message });
const gate = Semaphore.makeUnsafe(1);
export const EchoLocalRoleSchema = Schema.Literals(["master", "worker", "off"]);

/** Project the desktop registry onto native T3 settings before the first window can open. */
export const echoDesktopSettingsLayer = Layer.effect(
  DesktopAppSettings.DesktopAppSettings,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const settings = yield* DesktopAppSettings.make;
    let enabled = false;
    let firstLoad = true;
    const project = (value: DesktopAppSettings.DesktopSettings) =>
      value.localEnvironmentEnabled === enabled
        ? value
        : { ...value, localEnvironmentEnabled: enabled };
    return DesktopAppSettings.DesktopAppSettings.of({
      ...settings,
      get: settings.get.pipe(Effect.map(project)),
      load: Effect.gen(function* () {
        const loaded = yield* settings.load;
        const registry = firstLoad
          ? initializeRegistry(environment.stateDir, openedAtLogin(), () =>
              setLogin(environment, false),
            )
          : readRegistry(environment.stateDir);
        enabled = primaryRole(registry) !== "off";
        firstLoad = false;
        return project(loaded);
      }),
      setLocalEnvironmentEnabled: Effect.fn("desktop.echo.setLocalEnvironmentEnabled")(function* (
        target: boolean,
      ) {
        const current = requireRegistry(environment.stateDir);
        const changed = enabled !== target;
        if (changed) {
          commitServiceChange(environment, current, withWorker(current, target));
          enabled = target;
          audit(environment.stateDir, target ? "worker-enabled" : "worker-disabled");
        }
        return { changed, settings: project(yield* settings.get) };
      }, gate.withPermits(1)),
    });
  }),
);

export const getEchoLocalRole = makeSyncIpcMethod({
  channel: "echo:get-local-role",
  result: EchoLocalRoleSchema,
  handler: Effect.fn("desktop.ipc.echoLocalRole.get")(function* () {
    const settings = yield* (yield* DesktopAppSettings.DesktopAppSettings).get;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return settings.localEnvironmentEnabled
      ? primaryRole(readRegistry(environment.stateDir))
      : "off";
  }),
});

const relaunch = Effect.fn("desktop.echo.relaunch")(function* () {
  const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
  yield* lifecycle.relaunch("echo-local-services");
});

export const setEchoLocalRole = makeIpcMethod({
  channel: "echo:set-local-role",
  payload: EchoLocalRoleSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.echoLocalRole.set")(function* (role) {
    if (role === "master") {
      return yield* failure("Create or start a workspace in Settings > Workspaces.");
    }
    const settings = yield* DesktopAppSettings.DesktopAppSettings;
    const change = yield* settings.setLocalEnvironmentEnabled(role === "worker");
    if (change.changed) yield* relaunch();
  }),
});

const getEchoHosts = makeSyncIpcMethod({
  channel: "echo:get-hosts",
  result: HostStatusSchema,
  handler: Effect.fn("desktop.ipc.echoHosts.get")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return hostStatus(environment.stateDir);
  }),
});

/** Changes to the registry entry alone, which stay possible while a workspace's data is missing. */
const entryOnly: ReadonlySet<HostAction["kind"]> = new Set([
  "stop",
  "rename",
  "delete",
  "unarchive",
]);

const manage = Effect.fn("desktop.ipc.echoHosts.manage")(function* (action: HostAction) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const dir = environment.stateDir;
  if (action.kind === "repair") {
    if (readRegistry(dir)) return;
    repairRegistry(dir);
    setLogin(environment, false);
    return yield* relaunch();
  }
  const registry = requireRegistry(dir);
  if (action.kind === "create") {
    const host = createHost(dir, action);
    return yield* startHost(host);
  }
  if (action.kind === "workerAutostart") {
    if (typeof action.enabled !== "boolean" || !registry.workerEnabled) {
      return yield* failure("Enable local execution first.");
    }
    const next = { ...registry, workerAutoStart: action.enabled };
    commitServiceChange(environment, registry, next);
    audit(dir, action.enabled ? "worker-login-enabled" : "worker-login-disabled");
    return;
  }
  const original = registry.hosts.find((host) => host.id === action.id);
  if (!original) return yield* failure("Unknown local workspace.");
  const data = homeState(dir, original);
  if (data === "missing" && !entryOnly.has(action.kind)) return yield* failure(missingHomeMessage);
  let host = updateHost(original, action);
  // Archiving is a registry-only operation. Never open a damaged database or replace
  // the last verified snapshot just to take a workspace out of active use.
  if (action.kind === "backup" || action.kind === "restore") {
    const restore = action.kind === "restore";
    host = yield* Effect.tryPromise({
      try: () => snapshotHost(dir, host, restore),
      catch: (cause) => failure(cause instanceof Error ? cause.message : "Snapshot failed."),
    });
  }
  if (host.primary && host.running && registry.workerEnabled) {
    return yield* failure("Disable local execution before starting this original workspace.");
  }
  const next = { ...registry, hosts: registry.hosts.map((h) => (h.id === host.id ? host : h)) };
  // A stale pool entry must never keep using the previous account after a switch.
  if (action.kind === "agentProfile") yield* stopHost(original);
  commitServiceChange(environment, registry, next);
  // Finish stopping before an audit failure can interrupt the transition.
  if (action.kind === "stop" && !host.primary) yield* stopHost(host);
  audit(dir, action.kind, host.id);
  if (host.primary && original.running !== host.running) return yield* relaunch();
  if (action.kind === "start") yield* startHost(host);
}, gate.withPermits(1));

export const registerEchoLocalRoleIpc = Effect.gen(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* registerWindowIpc;
  yield* ipc.handleSync(getEchoLocalRole);
  yield* ipc.handle(setEchoLocalRole);
  yield* ipc.handleSync(getEchoHosts);
  yield* ipc.handle(
    makeIpcMethod({
      channel: "echo:manage-host",
      payload: HostActionSchema,
      result: Schema.Void,
      handler: manage,
    }),
  );
});
