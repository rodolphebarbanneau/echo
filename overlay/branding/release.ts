/** Echo owns its title and default stage artwork, even when connecting to a different server. */
export function resolveEchoStage(version: string, development: boolean) {
  if (development) return "Dev";
  if (/^[^-+]+-(?:nightly|preview)\.\d{8}\.\d+$/u.test(version)) return "Nightly";
  if (/-alpha(?:[.-]|$)/iu.test(version)) return "Alpha";
  return "Beta";
}
