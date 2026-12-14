import type { ShellEnvironmentPatch } from "@t3tools/contracts";

// Late shell discovery reaches every backend. Preserve tools, display settings and
// trust roots. Account directories, authentication sockets and new keys stay private.
const workspaceKeys: ReadonlySet<string> = new Set([
  "PATH",
  "ANDROID_HOME",
  "ANDROID_SDK_ROOT",
  "JAVA_HOME",
  "PNPM_HOME",
  "FNM_DIR",
  "FNM_MULTISHELL_PATH",
  "HOMEBREW_PREFIX",
  "HOMEBREW_CELLAR",
  "HOMEBREW_REPOSITORY",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_CURRENT_DESKTOP",
  "XDG_SESSION_DESKTOP",
  "XDG_SESSION_TYPE",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "DO_NOT_TRACK",
  "T3CODE_TELEMETRY_ENABLED",
] satisfies (keyof ShellEnvironmentPatch)[]);

export function workspaceShellPatch(
  env: NodeJS.ProcessEnv,
  patch: ShellEnvironmentPatch,
): ShellEnvironmentPatch {
  if (env.ECHO_WORKSPACE_PROFILE !== "1") return patch;
  return Object.fromEntries(Object.entries(patch).filter(([key]) => workspaceKeys.has(key)));
}
