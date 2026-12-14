import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

/** Do not copy the launching shell, npm's config, login credentials or Node preload flags. */
export function offlineEnvironment(root: string): NodeJS.ProcessEnv {
  const home = resolve(root);
  const temp = join(home, "tmp");
  mkdirSync(temp, { recursive: true });
  for (const profile of [".codex", ".claude"]) {
    mkdirSync(join(home, profile), { recursive: true, mode: 0o700 });
  }
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(join(home, "local"), { recursive: true });
  const windows = process.platform === "win32";
  const git = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((directory) => join(directory, windows ? "git.exe" : "git"))
    .find(existsSync);
  if (!git) throw new Error("Offline verification requires Git.");
  const env: NodeJS.ProcessEnv = {};
  if (windows) {
    for (const key of ["SystemRoot", "WINDIR", "PATHEXT", "ComSpec"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
  }
  return {
    ...env,
    PATH: [
      dirname(realpathSync(git)),
      dirname(process.execPath),
      ...(windows ? [join(env.SystemRoot!, "System32")] : ["/usr/bin", "/bin"]),
    ].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "config"),
    LOCALAPPDATA: join(home, "local"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    ECHO_HOME: join(home, "echo"),
    TMP: temp,
    TEMP: temp,
    TMPDIR: temp,
    ECHO_ENABLED: "1",
    T3CODE_ENVIRONMENT_LABEL: "Demo workstation",
    T3CODE_DEV_MANAGED_POLICY_PATH: join(home, "test-policy.json"),
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
    T3CODE_NO_BROWSER: "1",
    GIT_AUTHOR_NAME: "Echo test",
    GIT_COMMITTER_NAME: "Echo test",
    GIT_AUTHOR_EMAIL: "demo@example.invalid",
    GIT_COMMITTER_EMAIL: "demo@example.invalid",
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig-offline"),
    GIT_CONFIG_NOSYSTEM: "1",
    // A demo inside a checkout must not discover its remotes and start a forge CLI.
    // Git excludes the ceiling itself, so repositories in the demo still work.
    GIT_CEILING_DIRECTORIES: dirname(realpathSync(home)),
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "core.hooksPath",
    GIT_CONFIG_VALUE_1: join(home, "disabled-hooks"),
    NO_UPDATE_NOTIFIER: "1",
    DO_NOT_TRACK: "1",
    LANG: "en_US.UTF-8",
  };
}
