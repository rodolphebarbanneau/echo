import type { EnvironmentId } from "@echo/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { enrollWithConfirmation, grantExecution } from "./machineGrant";

const machine = "desk" as EnvironmentId;
function setup() {
  return {
    environmentId: machine,
    addresses: ["http://localhost:9000", "https://desk.local/"],
    issue: vi.fn().mockResolvedValue({ id: "pair1", credential: "one-time" }),
    revoke: vi.fn().mockResolvedValue(true),
    mutate: vi.fn().mockResolvedValue({ environmentId: machine }),
  };
}

describe("Independent workspace execution grants", () => {
  it("reconciles an uncertain response before allowing another authorization", async () => {
    const input = setup();
    input.mutate.mockRejectedValue(new Error("Response lost"));
    const refreshSnapshot = vi.fn().mockRejectedValue(new Error("Disconnected"));
    const outcome = await enrollWithConfirmation({
      authorize: (mutate) => grantExecution({ ...input, mutate }),
      mutate: input.mutate,
      refreshSnapshot,
      signal: new AbortController().signal,
    });
    expect(outcome.status).toBe("unknown");
    expect(input.mutate).toHaveBeenCalledTimes(1);
    expect(refreshSnapshot).toHaveBeenCalledTimes(1);
    expect(input.revoke).toHaveBeenCalledExactlyOnceWith("pair1");
  });

  it("requests only run and read rights, bound to the selected environment", async () => {
    const input = setup();
    await grantExecution(input);
    expect(input.issue).toHaveBeenCalledExactlyOnceWith([
      "orchestration:read",
      "orchestration:operate",
    ]);
    expect(input.mutate).toHaveBeenCalledExactlyOnceWith("echo.fleet.addWorker", {
      expectedEnvironmentId: machine,
      pairingUrl: "https://desk.local/pair#token=one-time",
    });
    expect(input.revoke).not.toHaveBeenCalled();
  });

  it("explains how to retire old device grants without exposing the pairing link", async () => {
    const input = setup();
    input.mutate.mockRejectedValue(new Error("Revoke device grants before pairing #token=private"));
    await expect(grantExecution(input)).rejects.toMatchObject({
      reason: "permission",
      message:
        "Revoke this machine's device grants in Sharing & access → Workspace devices before reauthorizing it.",
    });
    expect(input.revoke).toHaveBeenCalledExactlyOnceWith("pair1");
  });

  it("requires a manual link when minting is denied", async () => {
    const input = setup();
    input.issue.mockResolvedValue(null);
    await expect(grantExecution(input)).rejects.toMatchObject({ reason: "permission" });
    expect(input.mutate).not.toHaveBeenCalled();
  });

  it("binds the selected permissions to both the native link and the reviewed execution session", async () => {
    const input = setup();
    const grant = {
      additionalScopes: ["filesystem:read", "source-control:write"],
      expectedSessionSecretRef: "original",
    } as const;
    await grantExecution({ ...input, grant });
    expect(input.issue).toHaveBeenCalledExactlyOnceWith([
      "orchestration:read",
      "orchestration:operate",
      ...grant.additionalScopes,
    ]);
    expect(input.mutate).toHaveBeenCalledExactlyOnceWith("echo.fleet.addWorker", {
      ...grant,
      expectedEnvironmentId: machine,
      pairingUrl: "https://desk.local/pair#token=one-time",
    });
  });

  it("uses only the primary worker's prepared loopback URL with a verified co-located host", async () => {
    const input = setup();
    const workspaceId = "workspace" as EnvironmentId;
    const host = { environmentId: workspaceId, primary: false, running: true, archived: false };
    const localMachine = {
      workspaceId,
      primaryId: machine,
      hosts: [host],
      primaryUrl: "http://127.0.0.1:8123/",
    };
    for (const invalid of [
      { ...localMachine, workspaceId: machine },
      { ...localMachine, primaryId: null },
      { ...localMachine, hosts: [{ ...host, running: false }] },
      { ...localMachine, hosts: [{ ...host, archived: true }] },
      { ...localMachine, hosts: [{ ...host, primary: true }] },
      { ...localMachine, primaryUrl: "http://other.example:8123" },
    ]) {
      await expect(
        grantExecution({ ...input, addresses: [], localMachine: invalid }),
      ).rejects.toMatchObject({ reason: "address" });
    }
    expect(input.issue).not.toHaveBeenCalled();
    await grantExecution({ ...input, addresses: [], localMachine });
    expect(input.mutate).toHaveBeenCalledExactlyOnceWith("echo.fleet.addWorker", {
      expectedEnvironmentId: machine,
      pairingUrl: "http://127.0.0.1:8123/pair#token=one-time",
    });
  });

  it("never mints for loopback, credential-bearing addresses or a mismatched endpoint", async () => {
    const input = setup();
    const addresses = [
      "http://127.0.0.1:8080/",
      "http://[::1]:8000",
      "https://token@other.invalid/",
      "https://desk.local?token=secret",
    ];
    await expect(grantExecution({ ...input, addresses })).rejects.toMatchObject({
      reason: "address",
    });
    await expect(
      grantExecution({ ...input, endpointUrl: "https://other.invalid" }),
    ).rejects.toMatchObject({ reason: "address" });
    expect(input.issue).not.toHaveBeenCalled();
    expect(input.mutate).not.toHaveBeenCalled();
  });

  it("cleans up unused grants without exposing secrets or removing the device route", async () => {
    const input = setup();
    input.mutate.mockRejectedValue(new Error("failure at /pair#token=secret"));
    const operation = grantExecution(input);
    await expect(operation).rejects.toMatchObject({ reason: "connection" });
    await expect(operation).rejects.not.toThrow("secret");
    expect(input.revoke).toHaveBeenCalledExactlyOnceWith("pair1");
    expect(input.mutate).toHaveBeenCalledTimes(1);
  });

  it("does not submit a credential when the workspace changes during issuance", async () => {
    const controller = new AbortController();
    const input = setup();
    const pending = grantExecution({ ...input, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(input.mutate).not.toHaveBeenCalled();
    expect(input.revoke).toHaveBeenCalledExactlyOnceWith("pair1");
  });

  it("reports identity mismatches and orphaned grant cleanup accurately", async () => {
    const input = setup();
    input.mutate.mockResolvedValue({ environmentId: "wrong" });
    input.revoke.mockResolvedValue(false);
    const operation = grantExecution(input);
    await expect(operation).rejects.toMatchObject({ reason: "identity" });
    await expect(operation).rejects.toThrow("Sharing & access");
  });
});
