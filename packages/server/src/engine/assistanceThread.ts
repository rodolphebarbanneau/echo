import { ThreadId } from "@echo/contracts";
import { sha256Hex } from "../recordIdentity.ts";

const ASSISTANCE_PREFIX = "thr_echo_assist_";

// Keep recovery instructions identical for an existing helper, a fresh launch
// and the Orchestrator that receives a blocker after the helper has returned.
export const SHARED_BROWSER_GUIDANCE =
  "In the Space’s Actions → By you, find the original approved assistance Action. Choose Open shared browser and keep it visible. If several tabs are listed, identify the helper’s exact tab by the short ID at the start of its tab ID (for example, tab_3). If no tab is listed, use Open helper thread when available to check the latest update.";

export const SUPERVISED_APPROVAL_EXPIRED =
  "The approval expired before the browser started. Ask the Orchestrator for a fresh request.";
export const SUPERVISED_BROWSER_UNAVAILABLE =
  "This machine cannot verify a supervised browser. Update Echo on the machine or complete the task manually.";

// The provider can request a preview before Echo receives the launch receipt.
// Assign the same guarded thread on every retry, including remote launches.
export function supervisedBrowserThreadId(commandId: string): ThreadId {
  return ThreadId.make(ASSISTANCE_PREFIX + sha256Hex(commandId));
}

// The marker only restricts access. It never grants ownership or user consent.
export function isSupervisedBrowserThread(threadId: string): boolean {
  return threadId.startsWith(ASSISTANCE_PREFIX);
}
