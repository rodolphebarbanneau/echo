import type { Action } from "./action.ts";
import { hasPrivateAccess } from "./accessDependency.ts";

export { accessDependency, contrastiveClause, isNegatedAccess } from "./accessDependency.ts";

/** These confirmations acknowledge work completed outside the chat. */
export function isManualSetupAction(action: Action): boolean {
  return (
    action.source === "engine" &&
    (action.dedupeKey.startsWith("handoff:") ||
      (action.dedupeKey.startsWith("report-question:") && action.kind === "review"))
  );
}

// Keep ordinary references to source code, pinned items and test results out
// of the private flow. A bare PIN is a credential, a verb such as "pin this" is not.
const credential =
  /\b(?:pass(?:words?|phrases?|codes?|keys?)|secrets?|tokens?|credentials?|api[ _-]?keys?|(?:private|access|client|signing|ssh)[ _-]?keys?|(?:client|api)[ _-]?secrets?|bearer|otp|totp|mfa|2fa|multi[ -]?factor|two[ -]?(?:factor|step)|one[ -]?time[ -]?(?:code|password)|(?:verification|security|auth(?:entication)?|recovery|backup|sms|login|access|confirmation)[ _-]?codes?|mot[s]? de passe|code de (?:vérification|sécurité|connexion)|clé api|contraseña)\b/iu;
const privateCode =
  /\b(?:your|my|the|a|an|enter|provide|share|send|type|verify|use|saisir|votre|le)\s+(?:\d+[ -]?digit\s+)?pin\b|\bpin(?:\s+(?:code|number|required|needed|is|\d{3,}\b)|\s*[:=?]|\s*$)|\b(?:enter|type|send|provide|share|paste|input|what(?:'s| is))\s+(?:(?:me|your|the|a|my)\s+){0,2}(?:\d+[ -]?digit\s+)?code\b|\b(?:your|my)\s+code\s*(?:is\s+|[:=]\s*)\d/imu;

export function isPrivateSetup(text: string): boolean {
  // Always check credentials and codes against the original text, including
  // quoted passages, negative statements and options.
  return credential.test(text) || privateCode.test(text) || hasPrivateAccess(text);
}
