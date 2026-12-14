import { AuthAccessWriteScope, type EnvironmentId } from "@t3tools/contracts";
import type { EchoContextValue } from "../EchoProvider";
import { executionLabel, receiptKey, recordReceipt } from "./executionReceipts";
import {
  machineAuthorizationError,
  executionScopes,
  grantExecution,
  registerExecution,
  trustedAddresses,
  usableOrigin,
  type ExecutionGrant,
} from "./machineGrant";
import {
  appAtomRegistry,
  authEnvironment,
  linkableMachines,
  parsePairingUrlFields,
  randomUUID,
  readEnvironment,
  readEnvironmentScope,
  readEnvironmentScopeDenied,
  readPreparedConnection,
  readPrimaryEnvironmentId,
  resolveDesktopPairingUrl,
  runAtomCommand,
  type EnvironmentPresentation,
} from "../t3";

type Mutate = EchoContextValue["mutate"];

export function executionAddresses(environment: EnvironmentPresentation | null): string[] {
  if (!environment) return [];
  const [machine] = linkableMachines({
    environments: [environment],
    threadEnvironmentId: null,
    connect: new Map(),
    links: [],
  });
  return trustedAddresses(machine?.urls ?? []);
}

export async function authorizeWithExecutionLink(
  mutate: Mutate,
  input: string,
  environmentId: EnvironmentId | null,
  grant: ExecutionGrant = {},
): Promise<void> {
  const fields = parsePairingUrlFields(input);
  const endpoint = fields && usableOrigin(fields.host);
  if (!endpoint || !fields?.pairingCode) {
    throw machineAuthorizationError(
      "credential",
      "Paste a fresh pairing link with an address reachable from the workspace host.",
    );
  }
  await registerExecution(
    mutate,
    resolveDesktopPairingUrl(endpoint, fields.pairingCode),
    environmentId,
    grant,
  );
}

// registerPairing/registerSsh resolve after saving the route. Wait for the authenticated
// session on that exact environment before requesting an independent execution credential.
async function waitForConnection(
  environmentId: EnvironmentId,
  grant: ExecutionGrant,
  signal?: AbortSignal,
) {
  const requiredScopes = [
    AuthAccessWriteScope,
    ...executionScopes,
    ...(grant.additionalScopes ?? []),
  ] as const;
  const deadline = Date.now() + 10_000;
  do {
    signal?.throwIfAborted();
    const environment = readEnvironment(environmentId);
    if (environment?.connection.phase === "connected") {
      if (requiredScopes.every((scope) => readEnvironmentScope(environmentId, scope)))
        return environment;
      if (requiredScopes.some((scope) => readEnvironmentScopeDenied(environmentId, scope))) {
        throw machineAuthorizationError(
          "permission",
          "This connection cannot issue credentials. Ask a machine administrator for an execution pairing link.",
        );
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  throw machineAuthorizationError(
    "connection",
    "This device has no active connection to the machine. Reconnect or use a separate execution pairing link.",
  );
}

export async function authorizeMachineExecution({
  environmentId,
  workspaceEnvironmentId = null,
  mutate,
  endpointUrl,
  grant = {},
  signal,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspaceEnvironmentId?: EnvironmentId | null;
  readonly mutate: Mutate;
  readonly endpointUrl?: string;
  readonly grant?: ExecutionGrant;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const environment = await waitForConnection(environmentId, grant, signal);
  const addresses = executionAddresses(environment);
  const primaryId = readPrimaryEnvironmentId();
  const desktop = window.desktopBridge;
  const localMachine =
    workspaceEnvironmentId &&
    primaryId === environmentId &&
    desktop?.getEchoLocalRole?.() === "worker" &&
    readEnvironmentScope(workspaceEnvironmentId, AuthAccessWriteScope)
      ? {
          workspaceId: workspaceEnvironmentId,
          primaryId,
          hosts: desktop.getEchoHosts?.().hosts ?? [],
          primaryUrl: readPreparedConnection(primaryId)?.httpBaseUrl,
        }
      : null;

  return grantExecution({
    environmentId,
    mutate,
    addresses,
    grant,
    ...(localMachine ? { localMachine } : {}),
    ...(signal ? { signal } : {}),
    ...(endpointUrl ? { endpointUrl } : {}),
    async issue(scopes) {
      const label = executionLabel(randomUUID());
      const issued = await runAtomCommand(
        appAtomRegistry,
        authEnvironment.createPairingCredential,
        { environmentId, input: { label, scopes } },
        { reportFailure: false, reportDefect: false },
      );
      if (issued._tag !== "Success") return null;
      if (workspaceEnvironmentId)
        recordReceipt(receiptKey(workspaceEnvironmentId, environmentId), label);
      return issued.value;
    },
    async revoke(id) {
      const revoked = await runAtomCommand(
        appAtomRegistry,
        authEnvironment.revokePairingLink,
        { environmentId, input: { id } },
        { reportFailure: false, reportDefect: false },
      );
      return revoked._tag === "Success";
    },
  });
}
