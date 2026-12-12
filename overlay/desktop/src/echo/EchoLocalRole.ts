// oxlint-disable-next-line effecttsgo/node-builtin-import -- sync helper used by backend start config and unit tests.
import * as NodeFs from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- pure path helper.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../app/DesktopLifecycle.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../ipc/DesktopIpc.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";

export const GET_ECHO_LOCAL_ROLE_CHANNEL = "echo:get-local-role";
export const SET_ECHO_LOCAL_ROLE_CHANNEL = "echo:set-local-role";

export const EchoLocalRoleSchema = Schema.Literals(["master", "worker", "off"]);
export type EchoLocalRole = typeof EchoLocalRoleSchema.Type;

const ECHO_LOCAL_ROLE_FILE = "echo-local-role.json";

interface PersistedEchoLocalRole {
  readonly localMasterEnabled: boolean;
}

export function echoLocalRoleFilePath(stateDir: string): string {
  return NodePath.join(stateDir, ECHO_LOCAL_ROLE_FILE);
}

/**
 * Reads whether this desktop's local T3 backend should boot Echo Master.
 * Defaults to `true` when unset or unreadable so single-machine installs work out of the box.
 */
export function readLocalEchoMasterEnabledSync(stateDir: string): boolean {
  try {
    const raw = NodeFs.readFileSync(echoLocalRoleFilePath(stateDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedEchoLocalRole> | null;
    if (parsed && typeof parsed.localMasterEnabled === "boolean") {
      return parsed.localMasterEnabled;
    }
    return true;
  } catch {
    return true;
  }
}

export function resolveEchoLocalRole(
  localEnvironmentEnabled: boolean,
  localMasterEnabled: boolean,
): EchoLocalRole {
  if (!localEnvironmentEnabled) return "off";
  return localMasterEnabled ? "master" : "worker";
}

const writeLocalEchoMasterEnabled = (
  fileSystem: FileSystem.FileSystem,
  stateDir: string,
  localMasterEnabled: boolean,
) => {
  const filePath = echoLocalRoleFilePath(stateDir);
  const body = `${JSON.stringify({ localMasterEnabled } satisfies PersistedEchoLocalRole, null, 2)}\n`;
  return fileSystem
    .makeDirectory(stateDir, { recursive: true })
    .pipe(Effect.andThen(fileSystem.writeFileString(filePath, body)));
};

export const getEchoLocalRole = makeSyncIpcMethod({
  channel: GET_ECHO_LOCAL_ROLE_CHANNEL,
  result: EchoLocalRoleSchema,
  handler: Effect.fn("desktop.ipc.echoLocalRole.get")(function* () {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const settings = yield* appSettings.get;
    const localMasterEnabled = readLocalEchoMasterEnabledSync(environment.stateDir);
    return resolveEchoLocalRole(settings.localEnvironmentEnabled, localMasterEnabled);
  }),
});

export const setEchoLocalRole = makeIpcMethod({
  channel: SET_ECHO_LOCAL_ROLE_CHANNEL,
  payload: EchoLocalRoleSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.echoLocalRole.set")(function* (role) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;

    const currentSettings = yield* appSettings.get;
    const currentMasterEnabled = readLocalEchoMasterEnabledSync(environment.stateDir);
    const currentRole = resolveEchoLocalRole(
      currentSettings.localEnvironmentEnabled,
      currentMasterEnabled,
    );
    if (currentRole === role) {
      return;
    }

    const nextLocalEnabled = role !== "off";
    const nextMasterEnabled = role === "master";

    yield* writeLocalEchoMasterEnabled(fileSystem, environment.stateDir, nextMasterEnabled);
    yield* appSettings.setLocalEnvironmentEnabled(nextLocalEnabled);
    yield* lifecycle.relaunch(`echoLocalRole=${role}`);
  }),
});

export const registerEchoLocalRoleIpc = Effect.gen(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handleSync(getEchoLocalRole);
  yield* ipc.handle(setEchoLocalRole);
});
