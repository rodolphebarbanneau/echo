import {
  ECHO_RPC_METHODS,
  MACHINE_EXECUTION_SCOPES,
  MachineOptionalScopes,
  type EnvironmentId,
  type FleetEnvironment,
} from "@echo/contracts";
import type { AuthGrantScope } from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import * as Schema from "effect/Schema";
import type { EchoContextValue } from "../EchoProvider";

export const executionScopes = MACHINE_EXECUTION_SCOPES;
export type ExecutionGrant = {
  readonly additionalScopes?: MachineOptionalScopes;
  readonly expectedSessionSecretRef?: string;
};
const Reason = Schema.Literals(["address", "permission", "connection", "credential", "identity"]);
const isMachineOptionalScopes = Schema.is(MachineOptionalScopes);

export class MachineAuthorizationError extends Schema.TaggedError<MachineAuthorizationError>()(
  "MachineAuthorizationError",
  { reason: Reason, description: Schema.String },
) {
  override get message() {
    return this.description;
  }
}

export const isMachineAuthorizationError = Schema.is(MachineAuthorizationError);

export function machineAuthorizationError(reason: typeof Reason.Type, description: string) {
  return new MachineAuthorizationError({ reason, description });
}

// Workspaces connect from another process. A loopback SSH tunnel in the current client
// neither identifies the target there nor authorizes handing the tunnel to another machine.
export function usableOrigin(input: string): string | null {
  try {
    const url = new URL(input);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      isLocalLoopbackHost(url.hostname)
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function trustedAddresses(urls: readonly string[]): string[] {
  return [...new Set(urls.flatMap((url) => usableOrigin(url) ?? []))];
}

type DesktopHost = {
  readonly environmentId: string;
  readonly primary: boolean;
  readonly running: boolean;
  readonly archived: boolean;
};

// Only an independently running workspace on this desktop can use the native
// primary worker's loopback address. Neither a saved SSH route nor a pasted URL
// can establish co-location.
export function localMachineOrigin(input: {
  readonly workspaceId: EnvironmentId | null;
  readonly targetId: EnvironmentId;
  readonly primaryId: EnvironmentId | null;
  readonly hosts: readonly DesktopHost[];
  readonly primaryUrl: string | undefined;
}): string | null {
  if (
    !input.workspaceId ||
    input.targetId !== input.primaryId ||
    input.targetId === input.workspaceId ||
    !input.hosts.some(
      (host) =>
        host.environmentId === input.workspaceId && host.running && !host.primary && !host.archived,
    )
  ) {
    return null;
  }
  try {
    const url = new URL(input.primaryUrl ?? "");
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

function setupError(error: unknown): MachineAuthorizationError {
  if (isMachineAuthorizationError(error)) return error;
  // Never reflect transport errors or credential-bearing URLs into toasts or logs.
  const reason = error instanceof Error ? error.message : "";
  if (
    /identity|different (?:machine|environment)|mismatch|itself|already registered/iu.test(reason)
  ) {
    return machineAuthorizationError(
      "identity",
      "Check the selected machine. Its identity must match the pairing link and differ from the workspace host.",
    );
  }
  if (/protocol|upgrade|update required/iu.test(reason)) {
    return machineAuthorizationError(
      "connection",
      "Update the machine to a compatible version of T3 Code, then retry.",
    );
  }
  if (/device grants/iu.test(reason)) {
    return machineAuthorizationError(
      "permission",
      "Revoke this machine's device grants in Sharing & access → Workspace devices before reauthorizing it.",
    );
  }
  if (/permissions changed/iu.test(reason)) {
    return machineAuthorizationError(
      "identity",
      "This machine's permissions changed. Reopen Edit permissions and try again.",
    );
  }
  if (/scope|permission|forbidden|authorized|access:write|403/iu.test(reason)) {
    return machineAuthorizationError(
      "permission",
      "Check your workspace permissions. Create a fresh link on the machine with orchestration read, operate and the selected permissions.",
    );
  }
  if (/expired|invalid.*(?:code|credential)|401|pairing exchange failed/iu.test(reason)) {
    return machineAuthorizationError(
      "credential",
      "The pairing code was refused. Retry with a new one-time link.",
    );
  }
  return machineAuthorizationError(
    "connection",
    "The workspace host could not reach this machine. Check the VPN or choose a reachable address under Environments → Allow execution → Connection details.",
  );
}

type Mutate = EchoContextValue["mutate"];

// A lost response can follow a committed registration. Observe the host's
// current grant before offering a retry. Aborting a request after dispatch
// cannot be treated as withdrawing execution access.
export async function enrollWithConfirmation({
  authorize,
  mutate,
  refreshSnapshot,
  signal,
}: {
  readonly authorize: (submit: Mutate) => Promise<void>;
  readonly mutate: Mutate;
  readonly refreshSnapshot: EchoContextValue["refreshSnapshot"];
  readonly signal: AbortSignal;
}) {
  let submitted = false;
  try {
    signal.throwIfAborted();
    await authorize((method, payload) => {
      signal.throwIfAborted();
      submitted = true;
      return mutate(method, payload);
    });
    return { status: "confirmed" } as const;
  } catch (cause) {
    if (submitted && !signal.aborted) {
      try {
        await refreshSnapshot();
      } catch {
        return {
          status: "unknown",
          message: "Could not confirm execution access. Check this machine in Environments.",
        } as const;
      }
    }
    return { status: "failed", message: setupError(cause).message } as const;
  }
}

export async function registerExecution(
  mutate: Mutate,
  pairingUrl: string,
  expectedEnvironmentId: EnvironmentId | null,
  { additionalScopes, expectedSessionSecretRef }: ExecutionGrant = {},
) {
  try {
    const registered = await mutate<FleetEnvironment>(ECHO_RPC_METHODS.fleetAddMachine, {
      ...(expectedEnvironmentId ? { expectedEnvironmentId } : {}),
      ...(additionalScopes ? { additionalScopes } : {}),
      ...(expectedSessionSecretRef ? { expectedSessionSecretRef } : {}),
      pairingUrl,
    });
    if (expectedEnvironmentId && registered.environmentId !== expectedEnvironmentId) {
      throw machineAuthorizationError(
        "identity",
        "The workspace reported a different machine. Check the connection before retrying.",
      );
    }
  } catch (error) {
    throw setupError(error);
  }
}

type Grant = { readonly id: string; readonly credential: string };

export async function grantExecution({
  environmentId,
  mutate,
  addresses,
  endpointUrl,
  localMachine,
  signal,
  grant = {},
  issue,
  revoke,
}: {
  readonly environmentId: EnvironmentId;
  readonly mutate: Mutate;
  readonly addresses: readonly string[];
  readonly endpointUrl?: string;
  readonly localMachine?: Omit<Parameters<typeof localMachineOrigin>[0], "targetId">;
  readonly signal?: AbortSignal;
  readonly grant?: ExecutionGrant;
  readonly issue: (scopes: readonly AuthGrantScope[]) => Promise<Grant | null>;
  readonly revoke: (id: string) => Promise<boolean>;
}): Promise<void> {
  const valid = trustedAddresses(addresses);
  const local = localMachine && localMachineOrigin({ ...localMachine, targetId: environmentId });
  if (local) valid.unshift(local);
  const address = endpointUrl ?? valid[0];
  if (!address || !valid.includes(address)) {
    throw machineAuthorizationError(
      "address",
      "No network address is available to the workspace host. A local SSH tunnel only connects this device. Enable network access in Sharing & access or use a reachable VPN address.",
    );
  }
  signal?.throwIfAborted();
  const additional = grant.additionalScopes ?? [];
  if (!isMachineOptionalScopes(additional) || new Set(additional).size !== additional.length)
    throw machineAuthorizationError("permission", "Invalid machine permissions.");
  const issued = await issue([...executionScopes, ...additional]).catch(() => null);
  if (!issued) {
    throw machineAuthorizationError(
      "permission",
      "The machine could not issue an execution credential. Check access or supply a fresh pairing link.",
    );
  }
  try {
    signal?.throwIfAborted();
    const pairingUrl = setPairingTokenOnUrl(new URL("/pair", address), issued.credential).href;
    await registerExecution(mutate, pairingUrl, environmentId, grant);
  } catch (error) {
    // A failed reachability check can leave a one-time grant unconsumed.
    const revoked = await revoke(issued.id).catch(() => false);
    const failure = setupError(error);
    if (!revoked) {
      throw machineAuthorizationError(
        failure.reason,
        failure.message +
          " Check Sharing & access on the machine for an unused Echo workspace execution link.",
      );
    }
    throw failure;
  }
}
