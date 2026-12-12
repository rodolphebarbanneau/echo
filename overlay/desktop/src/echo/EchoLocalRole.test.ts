// oxlint-disable-next-line effecttsgo/node-builtin-import -- temp-dir unit test for local role persistence.
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- temp-dir unit test.
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  echoLocalRoleFilePath,
  readLocalEchoMasterEnabledSync,
  resolveEchoLocalRole,
} from "./EchoLocalRole.ts";

const createdDirs: Array<string> = [];

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    NodeFs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("EchoLocalRole", () => {
  it("defaults local Echo Master to enabled when config file does not exist or is invalid", () => {
    const dir = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "echo-role-test-"));
    createdDirs.push(dir);

    expect(readLocalEchoMasterEnabledSync(dir)).toBe(true);

    NodeFs.writeFileSync(echoLocalRoleFilePath(dir), "{not-json", "utf8");
    expect(readLocalEchoMasterEnabledSync(dir)).toBe(true);
  });

  it("reads explicit worker mode (localMasterEnabled: false) from stateDir", () => {
    const dir = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "echo-role-test-"));
    createdDirs.push(dir);

    NodeFs.writeFileSync(
      echoLocalRoleFilePath(dir),
      JSON.stringify({ localMasterEnabled: false }),
      "utf8",
    );
    expect(readLocalEchoMasterEnabledSync(dir)).toBe(false);
  });

  it("maps (localEnvironmentEnabled, localMasterEnabled) into master / worker / off roles", () => {
    expect(resolveEchoLocalRole(true, true)).toBe("master");
    expect(resolveEchoLocalRole(true, false)).toBe("worker");
    expect(resolveEchoLocalRole(false, true)).toBe("off");
    expect(resolveEchoLocalRole(false, false)).toBe("off");
  });
});
