import type { Device, DeviceGrant, FleetEnvironment } from "@echo/contracts";
import type { EchoClientState } from "../sync/changeFeed.ts";

export function selectFleetEnvironments(state: EchoClientState): ReadonlyArray<FleetEnvironment> {
  return [...state.environments.values()]
    .filter((env) => env.status !== "removed")
    .sort((a, b) =>
      a.role === "master" ? -1 : b.role === "master" ? 1 : a.name.localeCompare(b.name),
    );
}

export function selectMachineEnvironments(state: EchoClientState): ReadonlyArray<FleetEnvironment> {
  return selectFleetEnvironments(state).filter((env) => env.role === "worker");
}

export function selectActiveDevices(state: EchoClientState): ReadonlyArray<Device> {
  return [...state.devices.values()]
    .filter((d) => d.revokedAt === null)
    .sort((a, b) => b.enrolledAt.localeCompare(a.enrolledAt));
}

export function selectDeviceGrants(
  state: EchoClientState,
  deviceId: Device["id"],
): ReadonlyArray<DeviceGrant> {
  return state.deviceGrants.filter((g) => g.deviceId === deviceId && g.revokedAt === null);
}
