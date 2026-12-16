// oxlint-disable effecttsgo/node-builtin-import -- Exercise the real isolated files, ownership locks and recovery path.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { vendorCliInstallDirectories } from "@t3tools/shared/vendorCliInstall";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { snapshotHost } from "./EchoHostBackup.ts";
import {
  createHost,
  echoLocalRoleFilePath,
  homeState,
  hostPaths,
  hostStatus,
  initializeRegistry,
  primaryLaunchEnvironment,
  primaryRole,
  readLocalEchoMasterEnabledSync,
  readRegistry,
  repairRegistry,
  requireRegistry,
  saveRegistry,
  withWorker,
  updateHost,
} from "./EchoHostRegistry.ts";
import { commitServiceChange, hostEnvironment, setLogin } from "./EchoHostServices.ts";

function setWorker(dir: string, enabled: boolean) {
  saveRegistry(dir, withWorker(requireRegistry(dir), enabled));
}

const roots: string[] = [];
const local = "8d6a5599-b76a-408f-8458-065c6f81d60e";
const other = "7aedb32a-518e-462e-927f-f330a63d11b7";

function profile() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-test-"));
  roots.push(root);
  const dir = NodePath.join(root, "userdata");
  NodeFS.mkdirSync(dir);
  return dir;
}

function previousMaster(dir: string) {
  NodeFS.writeFileSync(NodePath.join(dir, "environment-id"), local + "\n");
  NodeFS.mkdirSync(NodePath.join(dir, "echo"));
  NodeFS.writeFileSync(NodePath.join(dir, "echo", "echo.sqlite"), "preserve");
}

function workspaceDatabase(file: string, extra: string) {
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE schema_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES ('schema_version','17'),('revision','31');
      CREATE TABLE environment(environment_id TEXT PRIMARY KEY, role TEXT, status TEXT, last_seen_at TEXT);
      INSERT INTO environment VALUES ('${local}', 'master', 'connected', NULL);
      ${extra}
    `);
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

describe("local services", () => {
  it("boots a fresh client without a server or default Master and only enables explicit worker execution", () => {
    const dir = profile();
    expect(readLocalEchoMasterEnabledSync(dir)).toBe(false);
    expect(primaryRole(initializeRegistry(dir))).toBe("off");
    expect(hostStatus(dir).status).toBe("unconfigured");
    expect(NodeFS.existsSync(NodePath.join(dir, "statev2.sqlite"))).toBe(false);
    setWorker(dir, true);
    expect(primaryRole(initializeRegistry(dir))).toBe("worker");
    expect(readLocalEchoMasterEnabledSync(dir)).toBe(false);
    expect(hostStatus(dir).hosts).toHaveLength(0);
    setWorker(dir, false);
    expect(primaryRole(initializeRegistry(dir))).toBe("off");
  });

  it("migrates an original Master without changing any T3 or Echo data and keeps a role backup", () => {
    const dir = profile();
    previousMaster(dir);
    const role = echoLocalRoleFilePath(dir);
    NodeFS.writeFileSync(role, '{"localMasterEnabled":true}');
    const first = initializeRegistry(dir);
    expect(primaryRole(first)).toBe("master");
    expect(initializeRegistry(dir)).toEqual(first);
    expect(hostStatus(dir).hosts).toMatchObject([{ primary: true, environmentId: local }]);
    expect(NodeFS.readFileSync(role + ".backup", "utf8")).toContain("true");
    expect(NodeFS.readFileSync(NodePath.join(dir, "echo", "echo.sqlite"), "utf8")).toBe("preserve");
    expect(() => setWorker(dir, true)).toThrow(/Stop hosting/u);
  });

  it("recognizes an implicit old Master while preserving an explicit disabled local setting", () => {
    const dir = profile();
    previousMaster(dir);
    NodeFS.writeFileSync(
      NodePath.join(dir, "desktop-settings.json"),
      '\uFEFF{ /* custom settings */ "localEnvironmentEnabled": false, }',
    );
    expect(primaryRole(initializeRegistry(dir))).toBe("off");
    expect(hostStatus(dir).hosts).toMatchObject([{ environmentId: local, running: false }]);
  });

  it("refuses to infer a running host from an unreadable execution preference", () => {
    const dir = profile();
    previousMaster(dir);
    NodeFS.writeFileSync(
      NodePath.join(dir, "desktop-settings.json"),
      '{"localEnvironmentEnabled":"false"}',
    );
    expect(initializeRegistry(dir)).toBeNull();
    expect(primaryRole(repairRegistry(dir))).toBe("off");
  });

  it("registers startup only once per desktop and undoes registration when persistence fails", () => {
    const dir = profile();
    const environment = {
      isPackaged: true,
      platform: "win32",
      stateDir: dir,
      homeDirectory: dir,
    } as const;
    initializeRegistry(dir);
    setWorker(dir, true);
    const current = requireRegistry(dir);
    const enabled = { ...current, workerAutoStart: true };
    const changes: boolean[] = [];
    const register = (value: boolean) => {
      changes.push(value);
    };
    expect(() =>
      commitServiceChange(environment, current, enabled, () => {
        throw new Error("Denied");
      }),
    ).toThrow(/Denied/u);
    expect(requireRegistry(dir)).toEqual(current);
    commitServiceChange(environment, current, enabled, register);
    commitServiceChange(environment, enabled, enabled, register);
    expect(changes).toEqual([true]);
    NodeFS.unlinkSync(NodePath.join(dir, "echo-hosts.json.backup"));
    NodeFS.mkdirSync(NodePath.join(dir, "echo-hosts.json.backup"));
    expect(() =>
      commitServiceChange(environment, enabled, withWorker(enabled, false), register),
    ).toThrow();
    expect(changes).toEqual([true, false, true]);
    expect(requireRegistry(dir)).toEqual(enabled);
  });

  it("creates and removes a single private Linux login file and uses native Mac and Windows settings", () => {
    const dir = profile();
    const environment = {
      isPackaged: true,
      platform: "linux",
      stateDir: dir,
      homeDirectory: dir,
    } as const;
    const calls: unknown[] = [];
    const system = {
      env: { XDG_CONFIG_HOME: dir, APPIMAGE: NodePath.join(dir, "Echo 100%.AppImage") },
      executable: "unused",
      register: (settings: unknown) => {
        calls.push(settings);
      },
    };
    const file = NodePath.join(dir, "autostart", "echo-desktop.desktop");
    setLogin(environment, true, system);
    expect(NodeFS.readFileSync(file, "utf8")).toContain('Echo 100%%.AppImage" --echo-login');
    setLogin(environment, false, system);
    expect(NodeFS.existsSync(file)).toBe(false);
    system.env.APPIMAGE += "\nExec=unexpected";
    expect(() => setLogin(environment, true, system)).toThrow(/Invalid/u);
    expect(NodeFS.existsSync(file)).toBe(false);
    setLogin({ ...environment, platform: "win32" }, true, system);
    setLogin({ ...environment, platform: "darwin" }, false, system);
    expect(calls).toEqual([{ openAtLogin: true, args: ["--echo-login"] }, { openAtLogin: false }]);
  });

  it("uses the original database at launch and blocks ambiguous migrations", () => {
    const dir = profile();
    NodeFS.writeFileSync(NodePath.join(dir, "environment-id"), local);
    NodeFS.writeFileSync(NodePath.join(dir, "..", "echo.sqlite"), "preserve");
    expect(primaryRole(initializeRegistry(dir))).toBe("master");
    expect(primaryLaunchEnvironment(dir)).toMatchObject({
      ECHO_ENABLED: "1",
      ECHO_HOME: NodePath.dirname(dir),
    });
    previousMaster(dir);
    expect(primaryLaunchEnvironment(dir)).toEqual({ ECHO_ENABLED: "0" });
    expect(hostStatus(dir).status).toBe("recovery");
  });

  it("only starts opted-in services at login and leaves manual start available", () => {
    const dir = profile();
    initializeRegistry(dir);
    setWorker(dir, true);
    const first = createHost(dir, { kind: "create", id: local, name: "One" });
    const second = createHost(dir, { kind: "create", id: other, name: "Two" });
    saveRegistry(dir, {
      ...requireRegistry(dir),
      hosts: [updateHost(first, { kind: "autostart", enabled: true }), second],
    });
    const stored = NodeFS.readFileSync(NodePath.join(dir, "echo-hosts.json"), "utf8");
    expect(primaryRole(initializeRegistry(dir, true))).toBe("off");
    expect(NodeFS.readFileSync(NodePath.join(dir, "echo-hosts.json"), "utf8")).toBe(stored);
    expect(hostStatus(dir).hosts.map((host) => host.running)).toEqual([true, false]);
    const login = requireRegistry(dir);
    saveRegistry(dir, {
      ...login,
      hosts: login.hosts.map((host) => updateHost(host, { kind: "rename", name: host.name + "!" })),
    });
    expect(primaryRole(readRegistry(dir))).toBe("off");
    expect(hostStatus(dir).hosts.map((host) => host.running)).toEqual([true, false]);
    expect(primaryRole(initializeRegistry(dir))).toBe("worker");
    expect(hostStatus(dir).hosts.map((host) => host.running)).toEqual([true, true]);
    initializeRegistry(dir, true);
    const selected = requireRegistry(dir);
    saveRegistry(dir, {
      ...selected,
      hosts: selected.hosts.map((host) => updateHost(host, { kind: "start" })),
    });
    expect(hostStatus(dir).hosts.map((host) => host.running)).toEqual([true, true]);
    saveRegistry(dir, {
      ...requireRegistry(dir),
      hosts: [first, updateHost(second, { kind: "stop", confirmed: true })],
    });
    expect(initializeRegistry(dir)?.hosts[1]?.running).toBe(false);
  });

  it("does not reactivate a deferred original host after an explicit switch to worker", () => {
    const dir = profile();
    previousMaster(dir);
    expect(primaryRole(initializeRegistry(dir, true))).toBe("off");
    expect(primaryLaunchEnvironment(dir)).toEqual({ ECHO_ENABLED: "0" });
    expect(primaryRole(initializeRegistry(dir))).toBe("master");
    initializeRegistry(dir, true);
    setWorker(dir, true);
    expect(primaryRole(initializeRegistry(dir))).toBe("worker");
    expect(requireRegistry(dir).hosts[0]?.running).toBe(false);
  });

  it("keeps a legacy Worker and a stopped original Master independent", () => {
    const dir = profile();
    previousMaster(dir);
    NodeFS.writeFileSync(echoLocalRoleFilePath(dir), '{"localMasterEnabled":false}');
    expect(primaryRole(initializeRegistry(dir))).toBe("worker");
    expect(hostStatus(dir).hosts[0]?.running).toBe(false);
    expect(readLocalEchoMasterEnabledSync(dir)).toBe(false);
  });

  it("fails closed on malformed role preferences, missing identity and version skew", () => {
    const dir = profile();
    NodeFS.writeFileSync(echoLocalRoleFilePath(dir), "{broken");
    expect(initializeRegistry(dir)).toBeNull();
    expect(hostStatus(dir).status).toBe("recovery");
    previousMaster(dir);
    NodeFS.unlinkSync(NodePath.join(dir, "environment-id"));
    expect(() => repairRegistry(dir)).toThrow(/incomplete/u);
    NodeFS.writeFileSync(NodePath.join(dir, "echo-hosts.json"), '{"version":2}');
    expect(() => repairRegistry(dir)).toThrow(/Upgrade/u);
    expect(readLocalEchoMasterEnabledSync(dir)).toBe(false);
  });

  it("recovers damaged and missing registries only on explicit repair, with auto-start off", () => {
    const dir = profile();
    previousMaster(dir);
    initializeRegistry(dir);
    const file = NodePath.join(dir, "echo-hosts.json");
    NodeFS.writeFileSync(file, "{broken");
    expect(initializeRegistry(dir)).toBeNull();
    expect(repairRegistry(dir).hosts[0]?.running).toBe(false);
    NodeFS.rmSync(file);
    expect(initializeRegistry(dir)).toBeNull();
    expect(repairRegistry(dir).hosts[0]?.environmentId).toBe(local);
    NodeFS.writeFileSync(NodePath.join(dir, "environment-id"), other);
    expect(readRegistry(dir)).toBeNull();
    expect(() => repairRegistry(dir)).toThrow(/identity/u);
  });

  it("stops only the workspace whose folder is gone, keeps every entry and never seeds a new identity", () => {
    const dir = profile();
    previousMaster(dir);
    initializeRegistry(dir);
    const one = createHost(dir, { kind: "create", id: other, name: "One" });
    const gone = createHost(dir, { kind: "create", name: "Gone" });
    const kept = createHost(dir, { kind: "create", name: "Archived" });
    const archived = updateHost(updateHost(kept, { kind: "stop", confirmed: true }), {
      kind: "delete",
      confirmed: true,
      name: "Archived",
    });
    saveRegistry(dir, {
      ...requireRegistry(dir),
      hosts: requireRegistry(dir).hosts.map((host) =>
        host.id === gone.id
          ? updateHost(host, { kind: "autostart", enabled: true })
          : host.id === kept.id
            ? archived
            : host,
      ),
    });
    const stored = NodeFS.readFileSync(NodePath.join(dir, "echo-hosts.json"), "utf8");
    for (const host of [gone, kept]) {
      NodeFS.rmSync(hostPaths(dir, host).home, { recursive: true });
    }

    // A read never writes: the stored document and the missing folders stay untouched.
    const live = readRegistry(dir);
    expect(live?.hosts.map((host) => [host.environmentId, host.running, host.autoStart])).toEqual([
      [local, true, false],
      [other, true, false],
      [gone.id, false, false],
      [kept.id, false, false],
    ]);
    expect(primaryRole(live)).toBe("master");
    expect(NodeFS.readFileSync(NodePath.join(dir, "echo-hosts.json"), "utf8")).toBe(stored);
    expect(hostStatus(dir)).toMatchObject({ status: "ready" });
    expect(hostStatus(dir).hosts.map((host) => host.unavailable ?? false)).toEqual([
      false,
      false,
      true,
      true,
    ]);

    const logins: string[] = [];
    const started = initializeRegistry(dir, false, () => logins.push("off"));
    expect(started).toEqual(live);
    expect(initializeRegistry(dir, false, () => logins.push("off"))).toEqual(live);
    expect(logins).toEqual(["off"]);
    const events = NodeFS.readFileSync(NodePath.join(dir, "echo-infrastructure.ndjson"), "utf8");
    expect(events.match(/"unavailable"/gu)).toHaveLength(1);
    expect(events).toContain(gone.id);

    const current = requireRegistry(dir);
    const missing = current.hosts.find((host) => host.id === gone.id)!;
    expect(() =>
      saveRegistry(dir, {
        ...current,
        hosts: current.hosts.map((host) =>
          host === missing ? updateHost(host, { kind: "start" }) : host,
        ),
      }),
    ).toThrow(/missing/u);
    expect(() => createHost(dir, { kind: "create", id: gone.id, name: "Gone" })).toThrow(
      /missing/u,
    );
    expect(NodeFS.existsSync(hostPaths(dir, gone).home)).toBe(false);
    saveRegistry(dir, {
      ...current,
      hosts: current.hosts.map((host) =>
        host === missing
          ? updateHost(host, { kind: "delete", confirmed: true, name: "Gone" })
          : host,
      ),
    });
    expect(readRegistry(dir)?.hosts.find((host) => host.id === one.id)?.running).toBe(true);

    // A restored folder is trusted again only through its own identity and an explicit start.
    NodeFS.mkdirSync(hostPaths(dir, kept).stateDir, { recursive: true });
    NodeFS.writeFileSync(hostPaths(dir, kept).identity, kept.id + "\n");
    expect(hostStatus(dir).hosts.find((host) => host.id === kept.id)).toEqual(archived);
  });

  it("repairs a damaged registry around a missing workspace and stays repeatable", () => {
    const dir = profile();
    initializeRegistry(dir);
    const one = createHost(dir, { kind: "create", id: local, name: "One" });
    const gone = createHost(dir, { kind: "create", id: other, name: "Gone" });
    NodeFS.rmSync(hostPaths(dir, gone).home, { recursive: true });
    const file = NodePath.join(dir, "echo-hosts.json");
    const damaged = () => NodeFS.readdirSync(dir).filter((name) => name.includes(".damaged-"));
    NodeFS.writeFileSync(file, "{broken");
    expect(hostStatus(dir).status).toBe("recovery");
    const repaired = repairRegistry(dir);
    expect(repaired.hosts.map((host) => [host.environmentId, host.running])).toEqual([
      [local, false],
      [other, false],
    ]);
    expect(readRegistry(dir)).toEqual(repaired);
    NodeFS.writeFileSync(file, "{broken");
    expect(repairRegistry(dir)).toEqual(repaired);
    expect(damaged()).toHaveLength(1);
    expect(NodeFS.existsSync(hostPaths(dir, gone).home)).toBe(false);
    expect(homeState(dir, one)).toBe("empty");
  });

  it("isolates secondary identity mismatches without touching that folder and fails closed on primary identity loss", async () => {
    const dir = profile();
    previousMaster(dir);
    initializeRegistry(dir);
    const host = createHost(dir, { kind: "create", id: other, name: "One" });
    const paths = hostPaths(dir, host);
    NodeFS.writeFileSync(NodePath.join(paths.home, "initialized"), host.id);
    expect(homeState(dir, host)).toBe("missing");
    expect(readRegistry(dir)?.hosts.map((item) => item.running)).toEqual([true, false]);

    NodeFS.writeFileSync(paths.identity, local + "\n");
    NodeFS.mkdirSync(paths.echoHome);
    NodeFS.writeFileSync(paths.database, "foreign files");
    const before = NodeFS.readdirSync(paths.home, { recursive: true });
    expect(primaryRole(initializeRegistry(dir))).toBe("master");
    expect(hostStatus(dir).hosts[1]).toMatchObject({ running: false, unavailable: true });
    const current = requireRegistry(dir);
    const stopped = current.hosts[1]!;
    expect(() => saveRegistry(dir, { ...current, hosts: [current.hosts[0]!, host] })).toThrow(
      /different environment/u,
    );
    expect(() => createHost(dir, { kind: "create", id: other, name: "One" })).toThrow(
      /different environment/u,
    );
    await expect(snapshotHost(dir, stopped, false)).rejects.toThrow(/different environment/u);
    await expect(snapshotHost(dir, stopped, true)).rejects.toThrow(/different environment/u);
    expect(NodeFS.readdirSync(paths.home, { recursive: true })).toEqual(before);
    expect(NodeFS.readFileSync(paths.database, "utf8")).toBe("foreign files");

    NodeFS.writeFileSync(paths.identity, other + "\n");
    expect(hostStatus(dir).hosts[1]).toEqual(stopped);
    expect(primaryRole(readRegistry(dir))).toBe("master");
    NodeFS.unlinkSync(NodePath.join(dir, "environment-id"));
    expect(readRegistry(dir)).toBeNull();
    expect(() => repairRegistry(dir)).toThrow(/identity/u);
  });

  it("uses native provider paths without inheriting keys, preload flags or another app's data", () => {
    const dir = profile();
    initializeRegistry(dir);
    const command = {
      kind: "create",
      id: local,
      name: "Personal",
      agentProfile: "system",
    } as const;
    const host = createHost(dir, command);
    expect(createHost(dir, command)).toEqual(host);
    expect(() => createHost(dir, { ...command, agentProfile: "workspace" })).toThrow(/in use/u);
    expect(hostStatus(dir).hosts[0]?.agentProfile).toBe("system");
    const parent = {
      Path: "cli-bin",
      USERPROFILE: "user-home",
      APPDATA: "roaming",
      LOCALAPPDATA: "local",
      SystemRoot: "windows",
      OS: "Windows_NT",
      NODE_OPTIONS: "--require unwanted",
      ECHO_HOME: "existing",
      T3CODE_HOME: "stock",
      ECHO_WORKSPACE_PROFILE: "1",
      T3CODE_DESKTOP_HOST_SCOPE: "other",
      OPENAI_API_KEY: "secret",
      ANTHROPIC_API_KEY: "secret",
      CLAUDE_CODE_OAUTH_TOKEN: "secret",
    };
    const env = hostEnvironment(dir, host, parent);
    expect(env).toMatchObject({
      Path: parent.Path,
      SystemRoot: parent.SystemRoot,
      OS: parent.OS,
      USERPROFILE: parent.USERPROFILE,
      APPDATA: parent.APPDATA,
      LOCALAPPDATA: parent.LOCALAPPDATA,
      T3CODE_HOME: hostPaths(dir, host).t3Home,
      ECHO_HOME: hostPaths(dir, host).echoHome,
      T3CODE_DESKTOP_HOST_SCOPE: host.id,
    });
    for (const key of [
      "CODEX_HOME",
      "CLAUDE_CONFIG_DIR",
      "HOME",
      "NODE_OPTIONS",
      "ECHO_WORKSPACE_PROFILE",
    ]) {
      expect(env).not.toHaveProperty(key);
    }
    expect(Object.values(env)).not.toContain("secret");
    // Run T3's actual vendor discovery on both environments. Check that the CLI
    // installation directories match even if the desktop app has its own home.
    for (const platform of ["win32", "darwin", "linux"] as const) {
      const account = { ...parent, HOME: "/home/test" };
      expect(
        vendorCliInstallDirectories({
          platform,
          home: "workspace",
          env: hostEnvironment(dir, host, account),
        }),
      ).toEqual(vendorCliInstallDirectories({ platform, home: "native", env: account }));
    }
    const custom = {
      HOME: "/home/test",
      XDG_CONFIG_HOME: "/test/config",
      CODEX_HOME: "/test/codex",
      CLAUDE_CONFIG_DIR: "/test/claude",
      OPENCODE_CONFIG_DIR: "/test/opencode",
    };
    expect(hostEnvironment(dir, host, custom)).toMatchObject(custom);
    expect(requireRegistry(dir).hosts[0]).toEqual(host);
    expect(NodeFS.readFileSync(NodePath.join(dir, "echo-hosts.json"), "utf8")).not.toContain(
      "/test/",
    );
  });

  it("requires a fresh start after switching the account of a workspace deferred at sign-in", () => {
    const dir = profile();
    initializeRegistry(dir);
    const changed = createHost(dir, { kind: "create", name: "One", agentProfile: "workspace" });
    const untouched = createHost(dir, { kind: "create", name: "Two", agentProfile: "system" });
    initializeRegistry(dir, true);
    const session = requireRegistry(dir);
    expect(session.hosts.every((host) => !host.running)).toBe(true);
    saveRegistry(dir, {
      ...session,
      hosts: session.hosts.map((host) =>
        host.id === changed.id
          ? updateHost(host, { kind: "agentProfile", agentProfile: "system", confirmed: true })
          : host,
      ),
    });
    initializeRegistry(dir, false);
    expect(requireRegistry(dir).hosts).toEqual([
      { ...changed, running: false, agentProfile: "system" },
      untouched,
    ]);
  });

  it("leaves older profiles private until a confirmed change on a stopped workspace", () => {
    const dir = profile();
    initializeRegistry(dir);
    const registry = requireRegistry(dir);
    const created = createHost(dir, { kind: "create", id: local, name: "One" });
    const { agentProfile, ...legacy } = created;
    expect(agentProfile).toBe("workspace");
    saveRegistry(dir, { ...registry, hosts: [legacy] });
    initializeRegistry(dir);
    const old = requireRegistry(dir).hosts[0]!;
    expect(old.agentProfile).toBeUndefined();
    const env = hostEnvironment(dir, old, { HOME: "outside", CLAUDE_CONFIG_DIR: "outside" });
    expect(env.CLAUDE_CONFIG_DIR).toBe(
      NodePath.join(hostPaths(dir, old).home, "profile", ".claude"),
    );
    expect(env.ECHO_WORKSPACE_PROFILE).toBe("1");
    const change = { kind: "agentProfile", agentProfile: "system", confirmed: true } as const;
    expect(() => updateHost(old, change)).toThrow(/Stop/u);
    const stopped = updateHost(old, { kind: "stop", confirmed: true });
    expect(() => updateHost(stopped, { ...change, confirmed: false })).toThrow(/Confirm/u);
    expect(() => updateHost(stopped, { kind: "agentProfile", confirmed: true })).toThrow(
      /Confirm/u,
    );
    expect(() => updateHost({ ...stopped, primary: true }, change)).toThrow(/original/u);
    expect(() => updateHost({ ...stopped, archived: true }, change)).toThrow(/archived/u);
    const changed = updateHost(stopped, change);
    saveRegistry(dir, { ...registry, hosts: [changed] });
    expect(hostStatus(dir).hosts[0]).toEqual({ ...stopped, agentProfile: "system" });
    expect(updateHost(changed, { ...change, agentProfile: "workspace" })).toEqual({
      ...stopped,
      agentProfile: "workspace",
    });
  });

  it("creates resumable workspaces in distinct native environments, with independent worker settings", () => {
    const dir = profile();
    initializeRegistry(dir);
    setWorker(dir, true);
    const command = { kind: "create", id: local, name: "One" } as const;
    const first = createHost(dir, command);
    expect(createHost(dir, command)).toEqual(first);
    const second = createHost(dir, { kind: "create", id: other, name: "Two" });
    expect(hostStatus(dir).hosts).toHaveLength(2);
    expect(primaryRole(readRegistry(dir))).toBe("worker");
    const parent = {
      PATH: "bin",
      OS: "Windows_NT",
      ECHO_HOME: "existing",
      OPENAI_API_KEY: "secret",
      NODE_OPTIONS: "--require bad",
      CODEX_HOME: "shared",
    };
    const a = hostEnvironment(dir, first, parent);
    const b = hostEnvironment(dir, second, parent);
    expect(a.PATH).toBe("bin");
    expect(a.OS).toBe(parent.OS);
    expect(a.OPENAI_API_KEY).toBeUndefined();
    expect(a.NODE_OPTIONS).toBeUndefined();
    expect(a.CODEX_HOME).not.toBe("shared");
    for (const key of [
      "HOME",
      "T3CODE_HOME",
      "ECHO_HOME",
      "CODEX_HOME",
      "CLAUDE_CONFIG_DIR",
      "T3CODE_DESKTOP_HOST_SCOPE",
    ]) {
      expect(a[key]).not.toBe(b[key]);
    }
    expect(NodeFS.readFileSync(hostPaths(dir, first).identity, "utf8").trim()).toBe(local);
    expect(() => createHost(dir, { ...command, id: "../escape" })).toThrow(/Invalid/u);
    expect(() => createHost(dir, { ...command, name: "Other" })).toThrow(/already in use/u);
    expect(() => createHost(dir, { ...command, name: " " })).toThrow(/name/u);
    expect(
      NodeFS.readFileSync(NodePath.join(dir, "echo-infrastructure.ndjson"), "utf8"),
    ).not.toContain("secret");
  });

  it("requires a stop confirmation and a separate matching-name confirmation to archive", () => {
    const dir = profile();
    initializeRegistry(dir);
    const host = createHost(dir, { kind: "create", name: "One" });
    expect(() => updateHost(host, { kind: "stop" })).toThrow(/Confirm/u);
    expect(() => updateHost(host, { kind: "delete", confirmed: true, name: "One" })).toThrow(
      /Stop/u,
    );
    const stopped = updateHost(host, { kind: "stop", confirmed: true });
    expect(() => updateHost(stopped, { kind: "delete", confirmed: true, name: "two" })).toThrow(
      /name/u,
    );
    const archived = updateHost(stopped, { kind: "delete", confirmed: true, name: "One" });
    expect(() => updateHost(archived, { kind: "start" })).toThrow(/Recover/u);
    expect(updateHost(archived, { kind: "unarchive" })).toEqual(stopped);
  });

  it("snapshots and restores offline, refuses a live owner and does not roll back grants", async () => {
    const dir = profile();
    initializeRegistry(dir);
    const host = createHost(dir, { kind: "create", id: local, name: "One" });
    const paths = hostPaths(dir, host);
    NodeFS.mkdirSync(paths.echoHome);
    workspaceDatabase(
      paths.database,
      "CREATE TABLE device(id TEXT); CREATE TABLE board(name TEXT); INSERT INTO board VALUES ('Original');",
    );
    const stopped = updateHost(host, { kind: "stop", confirmed: true });
    saveRegistry(dir, { ...requireRegistry(dir), hosts: [stopped] });
    const owner = new NodeSqlite.DatabaseSync(paths.database + ".writer");
    owner.exec("BEGIN EXCLUSIVE");
    try {
      await expect(snapshotHost(dir, stopped, false)).rejects.toThrow(/in use/u);
    } finally {
      owner.close();
    }
    const saved = await snapshotHost(dir, stopped, false);
    const changed = new NodeSqlite.DatabaseSync(paths.database);
    changed.exec("UPDATE board SET name='Changed'");
    changed.close();
    await snapshotHost(dir, saved, true);
    const restored = new NodeSqlite.DatabaseSync(paths.database);
    expect(restored.prepare("SELECT name FROM board").get()?.name).toBe("Original");
    restored.exec("INSERT INTO device VALUES ('later')");
    restored.close();
    await expect(snapshotHost(dir, saved, true)).rejects.toThrow(/protected/u);
  });

  it.each([
    "space_project",
    "space_file_access",
    "space_policy",
    "action",
    "action_delivery",
    "worker_command_receipt",
    "widget_approval",
    "device_grant",
    "effect_row",
    "worker_job",
    "active_review",
    "pending_wake",
    "echo_meta",
  ])("protects current %s rows against offline rollback", async (table) => {
    const dir = profile();
    initializeRegistry(dir);
    const host = createHost(dir, { kind: "create", id: local, name: "One" });
    const paths = hostPaths(dir, host);
    NodeFS.mkdirSync(paths.echoHome);
    workspaceDatabase(paths.database, "CREATE TABLE " + table + "(id TEXT)");
    const saved = await snapshotHost(
      dir,
      updateHost(host, { kind: "stop", confirmed: true }),
      false,
    );
    const changed = new NodeSqlite.DatabaseSync(paths.database);
    changed.exec("INSERT INTO " + table + " VALUES ('later')");
    changed.close();
    await expect(snapshotHost(dir, saved, true)).rejects.toThrow(/protected/u);
  });

  it("restores presentation changes while retaining processed events and mutation receipts", async () => {
    const dir = profile();
    initializeRegistry(dir);
    const host = createHost(dir, { kind: "create", id: local, name: "One" });
    const paths = hostPaths(dir, host);
    NodeFS.mkdirSync(paths.echoHome);
    workspaceDatabase(
      paths.database,
      `
      CREATE TABLE board(name TEXT);
      INSERT INTO board VALUES ('Original');
      CREATE TABLE activity(id TEXT PRIMARY KEY);
      CREATE TABLE fleet_event(id TEXT PRIMARY KEY, dedupe_key TEXT UNIQUE, processed_at TEXT);
      CREATE TABLE client_mutation(mutation_id TEXT PRIMARY KEY, response_json TEXT);
    `,
    );
    const saved = await snapshotHost(
      dir,
      updateHost(host, { kind: "stop", confirmed: true }),
      false,
    );
    const changed = new NodeSqlite.DatabaseSync(paths.database);
    changed.exec(`
      UPDATE board SET name='Changed';
      UPDATE environment SET status='retrying',last_seen_at='today';
      UPDATE schema_meta SET value='43' WHERE key='revision';
      INSERT INTO activity VALUES ('board.rename');
      INSERT INTO fleet_event VALUES ('one','observed','today');
      INSERT INTO client_mutation VALUES ('edit','{}');
    `);
    changed.close();
    await snapshotHost(dir, saved, true);
    const restored = new NodeSqlite.DatabaseSync(paths.database);
    try {
      expect(restored.prepare("SELECT name FROM board").get()?.name).toBe("Original");
      expect(
        restored.prepare("SELECT value FROM schema_meta WHERE key='revision'").get()?.value,
      ).toBe("44");
      expect(restored.prepare("SELECT dedupe_key FROM fleet_event").get()?.dedupe_key).toBe(
        "observed",
      );
      expect(restored.prepare("SELECT mutation_id FROM client_mutation").get()?.mutation_id).toBe(
        "edit",
      );
      restored.exec("INSERT INTO fleet_event VALUES ('two','queued',NULL)");
    } finally {
      restored.close();
    }
    await expect(snapshotHost(dir, saved, true)).rejects.toThrow(/protected/u);
    expect(
      NodeFS.readdirSync(paths.backups).filter((entry) => entry.startsWith("before-restore-")),
    ).toHaveLength(1);
    expect(NodeFS.readdirSync(paths.backups).some((entry) => entry.startsWith(".restore-"))).toBe(
      false,
    );
  });

  it("refuses a corrupt or differently owned restore and can archive the untouched original", async () => {
    const dir = profile();
    initializeRegistry(dir);
    const host = createHost(dir, { kind: "create", id: local, name: "One" });
    const paths = hostPaths(dir, host);
    NodeFS.mkdirSync(paths.echoHome);
    workspaceDatabase(paths.database, "");
    const saved = await snapshotHost(
      dir,
      updateHost(host, { kind: "stop", confirmed: true }),
      false,
    );
    const changed = new NodeSqlite.DatabaseSync(paths.database);
    changed.prepare("UPDATE environment SET environment_id=?").run(other);
    changed.close();
    await expect(snapshotHost(dir, saved, true)).rejects.toThrow(/verify/u);
    NodeFS.writeFileSync(paths.database, "damaged database bytes");
    const backups = NodeFS.readdirSync(paths.backups);
    await expect(snapshotHost(dir, saved, true)).rejects.toThrow(/Keep the original folder/u);
    await expect(snapshotHost(dir, saved, false)).rejects.toThrow(/archive/u);
    const archived = updateHost(saved, { kind: "delete", confirmed: true, name: saved.name });
    saveRegistry(dir, { ...requireRegistry(dir), hosts: [archived] });
    expect(requireRegistry(dir).hosts[0]).toMatchObject({
      archived: true,
      backupAt: saved.backupAt,
    });
    expect(NodeFS.readFileSync(paths.database, "utf8")).toBe("damaged database bytes");
    expect(NodeFS.readdirSync(paths.backups)).toEqual(backups);
  });

  it("refuses a snapshot of a missing workspace without creating files in its place", async () => {
    const dir = profile();
    initializeRegistry(dir);
    const host = updateHost(createHost(dir, { kind: "create", id: local, name: "One" }), {
      kind: "stop",
      confirmed: true,
    });
    const paths = hostPaths(dir, host);
    await expect(snapshotHost(dir, host, false)).rejects.toThrow(/no data/u);
    expect(NodeFS.readdirSync(paths.stateDir)).toEqual(["environment-id"]);
    NodeFS.unlinkSync(paths.identity);
    await expect(snapshotHost(dir, host, false)).rejects.toThrow(/missing/u);
    await expect(snapshotHost(dir, host, true)).rejects.toThrow(/missing/u);
    expect(NodeFS.readdirSync(paths.stateDir)).toEqual([]);
    expect(NodeFS.existsSync(paths.backups)).toBe(false);
  });
});
