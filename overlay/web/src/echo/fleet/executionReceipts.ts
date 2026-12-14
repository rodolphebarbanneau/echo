import { MACHINE_EXECUTION_SCOPES, MachineOptionalScope } from "@echo/contracts";
import type { AuthClientSession, AuthEnvironmentScope, EnvironmentId } from "@t3tools/contracts";

const allowed = new Set<AuthEnvironmentScope>([
  ...MACHINE_EXECUTION_SCOPES,
  ...MachineOptionalScope.literals,
]);

// A native administrator can revoke a stock T3 session, but the session cannot
// revoke itself. Only correlate labels minted by this device. Never accept a
// target session, a label or a credential supplied by the workspace.
type ReceiptStore = Pick<Storage, "getItem" | "setItem">;
const prefix = "Echo workspace execution · ";
const valid = (label: unknown): label is string =>
  typeof label === "string" &&
  label.startsWith(prefix) &&
  /^[a-f0-9]{32}$/iu.test(label.slice(prefix.length));

export function executionLabel(uuid: string) {
  return prefix + uuid.replaceAll("-", "");
}

export function receiptKey(workspaceId: EnvironmentId, machineId: EnvironmentId) {
  return "echo.execution.v1." + JSON.stringify([workspaceId, machineId]);
}

export function readReceipts(key: string, storage?: ReceiptStore): string[] {
  try {
    const raw = (storage ?? window.localStorage).getItem(key);
    const labels: unknown = raw && JSON.parse(raw);
    return Array.isArray(labels) ? labels.filter(valid) : [];
  } catch {
    return [];
  }
}

export function recordReceipt(key: string, label: string, storage?: ReceiptStore) {
  if (!valid(label)) return;
  try {
    // Keep retired sessions identifiable through re-pairing. Manual cleanup
    // remains available if storage is unavailable or the history rolls over.
    const labels = new Set([...readReceipts(key, storage), label]);
    (storage ?? window.localStorage).setItem(key, JSON.stringify([...labels].slice(-32)));
  } catch {
    // Browsers can deny persistent storage. Never block a valid connection.
  }
}

type Session = Pick<
  AuthClientSession,
  "client" | "method" | "subject" | "scopes" | "permissions" | "current" | "sessionId"
>;

function executionClient({ client }: Session) {
  return client;
}

export function matchExecutionSession(sessions: readonly Session[], receipts: readonly string[]) {
  for (const label of receipts) {
    if (!valid(label)) continue;
    const matching = sessions.filter((session) => executionClient(session).label === label);
    const [session] = matching;
    if (
      matching.length !== 1 ||
      !session ||
      session.current !== false ||
      session.method !== "bearer-access-token" ||
      session.subject !== "one-time-token" ||
      executionClient(session).deviceType !== "bot" ||
      sessions.some((other) => other !== session && other.sessionId === session.sessionId)
    )
      continue;
    const scopes = session.permissions ?? session.scopes;
    if (
      new Set(scopes).size === scopes.length &&
      scopes.every((scope) => allowed.has(scope)) &&
      MACHINE_EXECUTION_SCOPES.every((scope) => scopes.includes(scope))
    )
      return { sessionId: session.sessionId, label };
  }
  return null;
}
