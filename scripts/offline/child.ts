// Standalone IPC-only test entry. No runtime flag or import in the distributed application.
import { registerHooks } from "node:module";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { installFixtureGuard } from "./guard.ts";

if (
  !process.connected ||
  !process.send ||
  !process.permission ||
  resolve(process.env.HOME ?? "") !== process.cwd() ||
  process.env.ECHO_HOME !== join(process.cwd(), "echo")
) {
  throw new Error("Missing isolated fixture process.");
}
// The parent may fail at any point, including while imports are pending.
let revoke = () => {};
process.once("disconnect", () => {
  revoke();
  process.exit(1);
});
const timeout = setTimeout(() => process.exit(1), 90_000);
const [init] = await once(process, "message");
if (
  init?.type !== "fixture.start" ||
  typeof init.id !== "string" ||
  !Number.isInteger(init.port) ||
  init.port < 1 ||
  init.port > 65535 ||
  !["server", "service", "pair", "broken"].includes(init.mode)
) {
  throw new Error("Invalid offline startup handshake.");
}
const send = process.send.bind(process);
const denyAdapter = installFixtureGuard(init.port, (counter, label, stack) => {
  send({ type: "fixture.count", counter, label, stack }, () => process.exit(1));
});
const serverUrl = new URL("../../.build/t3code/apps/server/src/", import.meta.url);
const fixtureUrl = new URL("./composition.ts", import.meta.url).href;
const systemUrl = new URL("./native/system.ts", import.meta.url).href;
const aliases = new Map([
  ["provider/builtInDrivers.ts", fixtureUrl],
  ["echo/EchoHostLive.ts", fixtureUrl],
  ["provider/ModelManifest.ts", systemUrl],
  ["speech/platform.ts", systemUrl],
  ["environment/RemoteOpenTargets.ts", new URL("./native/discovery.ts", import.meta.url).href],
  ["preview/PortScanner.ts", new URL("./native/ports.ts", import.meta.url).href],
  ["sourceControl/SourceControlDiscovery.ts", new URL("./native/vcs.ts", import.meta.url).href],
  ["usage/UsageService.ts", new URL("./native/usage.ts", import.meta.url).href],
  ["auth/ServerSecretStore.ts", new URL("./native/secrets.ts", import.meta.url).href],
  ["os-jank.ts", systemUrl],
]);
const installed = new Set<string>();
const portableServices = new Set(
  [
    "process/SpawnWorker.ts",
    "process/NonBlockingSpawner.ts",
    "process/ProcessLauncher.ts",
    "process/providerProcesses.ts",
    "process/agentScope.ts",
    // Connecting a client must not probe the host desktop or its service manager.
    "process/externalLauncher.ts",
    "cloud/bootService.ts",
    "background/KeepAwake.ts",
    "resourceTelemetry/ResourceMonitorBinary.ts",
  ].map((path) => new URL(path, serverUrl).href),
);
// Resolve *whole modules* before evaluating T3. Never parse, patch or load a compiled bundle.
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (
      specifier === "@t3tools/shared/HostProcess" &&
      context.parentURL &&
      portableServices.has(context.parentURL)
    ) {
      return { url: new URL("./native/spawn.ts", import.meta.url).href, shortCircuit: true };
    }
    if (specifier === "@t3tools/shared/atomicWrite") {
      return {
        url: new URL("./native/atomic-write.ts", import.meta.url).href,
        shortCircuit: true,
      };
    }
    if (!result.url.startsWith(serverUrl.href)) return result;
    const name = result.url.slice(serverUrl.href.length);
    if (name.startsWith("provider/Drivers/") && name.endsWith("Driver.ts")) denyAdapter();
    const target = aliases.get(name);
    if (!target || target === context.parentURL) return result;
    installed.add(name);
    return { url: target, shortCircuit: true };
  },
});
const fixture = await import(fixtureUrl);
revoke = fixture.revokeLeases;
if (init.mode === "broken") fixture.verifyRegistration([]);
await import(new URL("server.ts", serverUrl).href);
const { runCli } = await import(new URL("binCli.ts", serverUrl).href);
if (installed.size !== aliases.size || fixture.BUILT_IN_DRIVERS.length !== 1) {
  throw new Error("Offline composition incomplete. Refusing startup.");
}
type Request =
  | { type: "fixture.reviewProject"; id: string }
  | { type: "fixture.lease"; id: string; workspacePath: string };
process.on("message", (input: Request) => {
  if (input?.type === "fixture.reviewProject") {
    fixture.bootstrapReviewProject().then(
      (project: unknown) => send({ id: input.id, project }),
      () => send({ id: input.id, error: "Could not create the offline review project." }),
    );
    return;
  }
  if (input?.type !== "fixture.lease") return;
  try {
    send({ id: input.id, authorization: fixture.leaseFor(input.workspacePath) });
  } catch {
    send({ id: input.id, error: "Fixture workspace is unavailable." });
  }
});
const args =
  init.mode === "pair"
    ? ["pair"]
    : [
        ...(init.mode === "service" ? ["serve"] : []),
        "--host",
        "127.0.0.1",
        "--port",
        String(init.port),
        "--no-browser",
      ];
process.argv.splice(2, Infinity, ...args, "--base-dir", join(process.cwd(), "t3"));
send({ id: init.id, type: "fixture.composed" });
clearTimeout(timeout);
if (init.mode === "pair") process.channel?.unref();
runCli();
