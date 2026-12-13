export { isPrivateSetup } from "@echo/contracts";

/** Limit known credential forms in display excerpts. User-only cards are excluded at their source. */
export function redactCredentials(output: string): string {
  return output
    .replace(
      /(\b(?:password|passphrase|credentials?|secret|(?:access[ _-]?)?token|api[ _-]?key|(?:mfa|2fa|one.time|verification|recovery|security) code|pin|otp|mot de passe|jeton|contraseña|passwort)\b[ \t]+(?:is|are|est|es|ist)\b[ \t]*[:=]?\s*)(?!\s|required\b|missing\b|needed\b|unavailable\b|invalid\b|expired\b|mandatory\b|requis\b|manquant\b)[^\r\n]+/giu,
      "$1[redacted]",
    )
    .replace(
      /-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[\w ]+ )?PRIVATE KEY-----|$)/gu,
      "[redacted]",
    )
    .replace(/\b(?:https?|ssh|postgres(?:ql)?|mysql):\/\/[^\s/@]+:[^\s/@]+@/giu, "[redacted]@")
    .replace(
      /\b(?:eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{10,})\b/gu,
      "[redacted]",
    )
    .replace(
      /(["']?\b(?:[\w-]{0,80}(?:token|password|api[_-]?key|secret)|passphrase|authorization|mot de passe|jeton|contraseña|credentials?|otp|pin|passwort|api key|(?:mfa|2fa|verification|recovery|security) code)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|(?:basic|bearer)\s+\S+)/giu,
      "$1[redacted]",
    )
    .replace(
      /(\bBearer\s+|\b[\w-]{0,80}(?:token|password|api[_-]?key|secret|passphrase|authorization|jeton|contraseña|credentials?|otp|pin|passwort|mot de passe|api key|(?:mfa|2fa|verification|recovery|security) code)\s*[:=]\s*)[^\s&]+/giu,
      "$1[redacted]",
    )
    .replace(/\b(?:gh[pousr]_|github_pat_|echo_session_|sk-)[\w-]{10,}/gu, "[redacted]");
}
