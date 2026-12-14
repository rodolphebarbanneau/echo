// oxlint-disable effecttsgo/node-builtin-import -- Exercise the real isolated files, ownership locks and recovery path.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { snapshotHost } from "./EchoHostBackup.ts";
import {
  createHost,
  echoLocalRoleFilePath,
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
import { commitServiceChange, isolatedEnvironment, setLogin } from "./EchoHostServices.ts";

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
    expect(primaryRole(initializeRegistry(dir, true))).toBe("off");
    expect(hostStatus(dir).hosts.map((host) => host.running)).toEqual([true, false]);
    setWorker(dir, true);
    expect(primaryRole(initializeRegistry(dir))).toBe("worker");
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
      ECHO_HOME: "existing",
      OPENAI_API_KEY: "secret",
      NODE_OPTIONS: "--require bad",
      CODEX_HOME: "shared",
    };
    const a = isolatedEnvironment(dir, first, parent);
    const b = isolatedEnvironment(dir, second, parent);
    expect(a.PATH).toBe("bin");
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
    const original = new NodeSqlite.DatabaseSync(paths.database);
    original.exec(
      "CREATE TABLE schema_meta(v INTEGER); CREATE TABLE device(id TEXT); CREATE TABLE board(name TEXT); INSERT INTO board VALUES ('Original')",
    );
    original.close();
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
});
