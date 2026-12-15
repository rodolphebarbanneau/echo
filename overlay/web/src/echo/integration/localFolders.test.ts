import { BearerConnectionTarget, SshConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { echoFolderBackendId, matchesFolderBackend } from "./localFolders";

const environmentId = EnvironmentId.make("one");
const local = { environmentId, label: "Workspace", connectionId: "local:echo:one" };

it("only accepts the local Echo registration for the requested environment", () => {
  const target = new BearerConnectionTarget(local);
  expect(echoFolderBackendId(environmentId, target)).toBe("echo:one");
  expect(echoFolderBackendId("two", target)).toBeNull();
  expect(echoFolderBackendId(environmentId, undefined)).toBeNull();
  expect(echoFolderBackendId(environmentId, new SshConnectionTarget(local))).toBeNull();
  for (const connectionId of ["saved", "echo:one", "local:wsl:Ubuntu", "local:echo:two"]) {
    const connection = new BearerConnectionTarget({ ...local, connectionId });
    expect(echoFolderBackendId(environmentId, connection)).toBeNull();
  }
});

it("requires a ready Echo backend with the same ID even when a loopback port is reused", () => {
  const url = "http://127.0.0.1:1234/";
  const entry = {
    id: "echo:one",
    label: "One",
    httpBaseUrl: url,
    wsBaseUrl: "ws://127.0.0.1:1234/",
  };
  const ready = { ...entry, bootstrapToken: "test" };
  const target = new BearerConnectionTarget(local);
  const wsl = { ...entry, id: "wsl:Ubuntu" };
  const ubuntu = new BearerConnectionTarget({ ...local, connectionId: "local:wsl:Ubuntu" });
  const stale = new BearerConnectionTarget({ ...local, connectionId: "local:echo:two" });
  expect(matchesFolderBackend(ready, url, environmentId, target)).toBe(true);
  expect(matchesFolderBackend(ready, url, environmentId, ubuntu)).toBe(false);
  expect(matchesFolderBackend(ready, url, environmentId, stale)).toBe(false);
  expect(matchesFolderBackend(ready, "http://127.0.0.1:9000/", environmentId, target)).toBe(false);
  expect(matchesFolderBackend(entry, url, environmentId, target)).toBe(false);
  expect(matchesFolderBackend(wsl, url, environmentId, ubuntu)).toBe(true);
  expect(matchesFolderBackend(wsl, url, environmentId, stale)).toBe(false);
  expect(matchesFolderBackend(wsl, url, environmentId, target)).toBe(false);
});
