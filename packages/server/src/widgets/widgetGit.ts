// oxlint-disable effecttsgo/node-builtin-import -- Isolate widget Git operations from user configuration.
import * as NodePath from "node:path";
/** Only what Git needs to start. Credentials, proxies and `GIT_*` overrides are not inherited. */
const GIT_ENV_PASSTHROUGH = new Set(["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"]);

export function widgetGitEnvironment(
  isolatedHome: string,
  sourceEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && GIT_ENV_PASSTHROUGH.has(key.toUpperCase())) env[key] = value;
  }
  const emptyConfig = NodePath.join(isolatedHome, "gitconfig");
  return {
    ...env,
    HOME: isolatedHome,
    USERPROFILE: isolatedHome,
    APPDATA: isolatedHome,
    LOCALAPPDATA: isolatedHome,
    XDG_CONFIG_HOME: isolatedHome,
    XDG_CACHE_HOME: isolatedHome,
    TMP: isolatedHome,
    TEMP: isolatedHome,
    TMPDIR: isolatedHome,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_SYSTEM: emptyConfig,
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
  };
}
