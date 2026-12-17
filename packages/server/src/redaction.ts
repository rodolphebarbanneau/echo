export { isPrivateSetup } from "@echo/contracts";

const PROSE_CREDENTIAL_GUARD =
  /(?:password|passphrase|credentials?|secret|token|api[ _-]?key|code|pin|otp|mot de passe|jeton|contraseña|passwort)\b[ \t]+(?:is|are|est|es|ist)\b/iu;
const PROSE_CREDENTIAL_RE =
  /(\b(?:password|passphrase|credentials?|secret|(?:access[ _-]?)?token|api[ _-]?key|(?:mfa|2fa|one.time|verification|recovery|security) code|pin|otp|mot de passe|jeton|contraseña|passwort)\b[ \t]+(?:is|are|est|es|ist)\b[ \t]*[:=]?\s*)(?!\s|required\b|missing\b|needed\b|unavailable\b|invalid\b|expired\b|mandatory\b|requis\b|manquant\b)[^\r\n]+/giu;
const PRIVATE_KEY_RE =
  /-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[\w ]+ )?PRIVATE KEY-----|$)/gu;
const URL_CREDENTIAL_RE = /\b(?:https?|ssh|postgres(?:ql)?|mysql):\/\/[^\s/@]+:[^\s/@]+@/giu;
const TOKEN_BLOB_GUARD = /(?:eyJ|AKIA|ASIA|xox[baprs]-)/u;
const TOKEN_BLOB_RE =
  /\b(?:eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{10,})\b/gu;
const QUOTED_ASSIGNMENT_RE =
  /((?:token|password|api[_-]?key|secret|passphrase|authorization|mot de passe|jeton|contraseña|credentials?|otp|pin|passwort|api key|(?:mfa|2fa|verification|recovery|security) code)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|(?:basic|bearer)\s+\S+)/giu;
const QUOTED_PREFIX_ALLOWED_RE = /^(?:token|password|api[_-]?key|secret)/iu;
const UNQUOTED_ASSIGNMENT_RE =
  /(\bBearer\s+|(?:token|password|api[_-]?key|secret|passphrase|authorization|jeton|contraseña|credentials?|otp|pin|passwort|mot de passe|api key|(?:mfa|2fa|verification|recovery|security) code)\s*[:=]\s*)[^\s&]+/giu;
const BEARER_ONLY_GUARD = /\bBearer\s/iu;
const BEARER_ONLY_RE = /(\bBearer\s+)[^\s&]+/giu;
const PREFIX_TOKEN_GUARD = /(?:gh[pousr]_|github_pat_|echo_session_|sk-)/u;
const PREFIX_TOKEN_RE = /\b(?:gh[pousr]_|github_pat_|echo_session_|sk-)[\w-]{10,}/gu;
const WORD_CHAR_RE = /\w/iu;

/** Equivalent to `\b[\w-]{0,80}` immediately preceding a word character at `offset`. */
function hasWordBoundaryPrefix(str: string, offset: number): boolean {
  if (offset === 0 || !WORD_CHAR_RE.test(str[offset - 1]!)) return true;
  const min = Math.max(0, offset - 80);
  for (let p = offset - 1; p >= min; p--) {
    if (!WORD_CHAR_RE.test(str[p]!)) return true;
  }
  return offset <= 80 || !WORD_CHAR_RE.test(str[offset - 81]!);
}

/** Limit known credential forms in display excerpts. User-only cards are excluded at their source. */
export function redactCredentials(output: string): string {
  if (!output) return output;
  let result = output;
  if (PROSE_CREDENTIAL_GUARD.test(result)) {
    // This complete status contains no value. Any additional text still goes
    // through normal redaction, including values starting with "available".
    if (/^no credentials are available[.!]?$/iu.test(result.trim())) return result;
    result = result.replace(PROSE_CREDENTIAL_RE, "$1[redacted]");
  }
  if (result.includes("PRIVATE KEY-----")) {
    result = result.replace(PRIVATE_KEY_RE, "[redacted]");
  }
  if (result.includes("://") && result.includes("@")) {
    result = result.replace(URL_CREDENTIAL_RE, "[redacted]@");
  }
  if (TOKEN_BLOB_GUARD.test(result)) {
    result = result.replace(TOKEN_BLOB_RE, "[redacted]");
  }
  if (result.includes(":") || result.includes("=")) {
    result = result.replace(
      QUOTED_ASSIGNMENT_RE,
      (match, prefix: string, offset: number, str: string) => {
        if (QUOTED_PREFIX_ALLOWED_RE.test(prefix)) {
          return hasWordBoundaryPrefix(str, offset) ? `${prefix}[redacted]` : match;
        }
        return offset === 0 || !WORD_CHAR_RE.test(str[offset - 1]!) ? `${prefix}[redacted]` : match;
      },
    );
    result = result.replace(
      UNQUOTED_ASSIGNMENT_RE,
      (match, prefix: string, offset: number, str: string) => {
        if (BEARER_ONLY_GUARD.test(prefix)) return `${prefix}[redacted]`;
        return hasWordBoundaryPrefix(str, offset) ? `${prefix}[redacted]` : match;
      },
    );
  } else if (BEARER_ONLY_GUARD.test(result)) {
    result = result.replace(BEARER_ONLY_RE, "$1[redacted]");
  }
  if (PREFIX_TOKEN_GUARD.test(result)) {
    result = result.replace(PREFIX_TOKEN_RE, "[redacted]");
  }
  return result;
}
