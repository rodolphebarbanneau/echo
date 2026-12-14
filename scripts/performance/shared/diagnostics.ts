const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const HEX_TOKEN_SEGMENT_RE = /^[0-9a-f]{16,}$/iu;
const OPAQUE_TOKEN_SEGMENT_RE = /^[A-Za-z0-9._~-]{24,}$/u;
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|cjs|css|html|svg|png|woff2?|json)$/iu;
const INLINE_URL_RE =
  /\b(?:(?:https?|wss?|echo(?:-dev)?|file):\/\/|(?:data|blob):)[^\s"'`<>)\]]+/giu;

function sanitizePathname(pathname: string): string {
  return pathname
    .split("/")
    .map((segment) => {
      if (!segment) return "";
      if (UUID_SEGMENT_RE.test(segment)) return ":uuid";
      if (HEX_TOKEN_SEGMENT_RE.test(segment) || /[=%]/u.test(segment)) return ":redacted";
      if (OPAQUE_TOKEN_SEGMENT_RE.test(segment) && !STATIC_ASSET_EXT_RE.test(segment)) {
        return ":redacted";
      }
      return segment;
    })
    .join("/");
}

export function sanitizeDiagnosticUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "data:" || parsed.protocol === "blob:") {
      return `${parsed.protocol}<redacted>`;
    }
    if (parsed.protocol === "file:") {
      return "file://<redacted>";
    }
    const pathname = sanitizePathname(parsed.pathname);
    if (["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) {
      const port = parsed.port ? ":<port>" : "";
      return `${parsed.protocol}//${parsed.hostname}${port}${pathname}`;
    }
    if (parsed.protocol === "echo:" || parsed.protocol === "echo-dev:") {
      return `${parsed.protocol}//${parsed.hostname}${pathname}`;
    }
    return `${parsed.protocol}//<redacted>`;
  } catch {
    return "<unparseable-url>";
  }
}

export function sanitizeConsoleText(rawText: string): string {
  return rawText.replace(INLINE_URL_RE, (match) => sanitizeDiagnosticUrl(match)).slice(0, 200);
}
