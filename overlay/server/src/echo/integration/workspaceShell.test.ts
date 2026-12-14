import { expect, it } from "vite-plus/test";
import { workspaceShellPatch } from "./workspaceShell.ts";

it("keeps native shell discovery for system profiles and protects workspace profiles on refresh", () => {
  const update = {
    PATH: "/cli/bin",
    ANDROID_HOME: "/opt/android",
    JAVA_HOME: "/opt/jdk",
    PNPM_HOME: "/cli/pnpm",
    DISPLAY: ":0",
    DBUS_SESSION_BUS_ADDRESS: "private",
    XDG_RUNTIME_DIR: "/run/user/1000",
    LANG: "en_US.UTF-8",
    LC_CTYPE: null,
    XDG_CONFIG_HOME: "/owner/.config",
    XDG_DATA_HOME: null,
    GH_CONFIG_DIR: "/owner/.config/gh",
    SSH_AUTH_SOCK: "/owner/agent",
  };
  expect(workspaceShellPatch({}, update)).toBe(update);
  expect(workspaceShellPatch({ ECHO_WORKSPACE_PROFILE: "1" }, update)).toEqual({
    PATH: update.PATH,
    ANDROID_HOME: update.ANDROID_HOME,
    JAVA_HOME: update.JAVA_HOME,
    PNPM_HOME: update.PNPM_HOME,
    DISPLAY: update.DISPLAY,
    LANG: update.LANG,
    LC_CTYPE: null,
  });
});
