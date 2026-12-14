export const HOST_RECOVERY_INSTRUCTIONS =
  "Echo couldn’t verify the local workspace data. Restore its original folder and identity on this computer, then reopen Echo.";

export type HostAction = Parameters<
  NonNullable<NonNullable<Window["desktopBridge"]>["manageEchoHost"]>
>[0];

type HostState = {
  readonly archived: boolean;
  readonly unavailable?: boolean;
};

/** A missing workspace can still be managed as a local registry entry.
 * An archived entry must be returned to the list before renaming it. */
export function canManageLocalHost(host: HostState, kind: HostAction["kind"]): boolean {
  if (host.archived) return kind === "unarchive";
  if (!host.unavailable) return true;
  return kind === "rename" || kind === "delete" || kind === "stop";
}
