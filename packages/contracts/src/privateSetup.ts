import type { Action } from "./action.ts";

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
const privateAccess =
  /\b(?:sign[ -]?in|log[ -]?in|connexion|se connecter)\b|\b(?:missing|need(?:s|ed)?|require[sd]?|no|pending|without|grant|request)\b.{0,30}\baccess\b|\baccess\b.{0,30}\b(?:missing|required|denied|pending|needed|unavailable|not available)\b|accès[^,;.!?\n]{0,40}(?:manqu|requis|refusé|nécessaire|indisponible|pas disponible)|(?:aucun accès|pas d['’]accès)\s+(?:disponible|à|au)|autorisation requise pour (?:le registre|se connecter)/iu;
// Mask only complete, unambiguous status phrases. The rest of the same
// sentence can still require private setup. Always check credentials and
// codes against the original text, including quoted passages and options.
const noAccessRequired =
  /\b(?:no (?:(?:new|additional|extra) )?access (?:is )?(?:required|needed|necessary)|(?:access|sign[ -]?in) is (?:not|no longer) (?:required|needed|necessary))\b|(?:aucun (?:nouvel )?accès (?:n['’]est )?(?:requis|nécessaire)|accès n['’]est (?:pas|plus) (?:requis|nécessaire))\b/giu;
const privateCode =
  /\b(?:your|my|the|a|an|enter|provide|share|send|type|verify|use|saisir|votre|le)\s+(?:\d+[ -]?digit\s+)?pin\b|\bpin(?:\s+(?:code|number|required|needed|is|\d{3,}\b)|\s*[:=?]|\s*$)|\b(?:enter|type|send|provide|share|paste|input|what(?:'s| is))\s+(?:(?:me|your|the|a|my)\s+){0,2}(?:\d+[ -]?digit\s+)?code\b|\b(?:your|my)\s+code\s*(?:is\s+|[:=]\s*)\d/imu;

export function isPrivateSetup(text: string): boolean {
  return (
    credential.test(text) ||
    privateCode.test(text) ||
    privateAccess.test(text.replace(noAccessRequired, "\n"))
  );
}
