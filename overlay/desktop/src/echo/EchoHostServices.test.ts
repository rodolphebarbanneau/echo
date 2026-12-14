// oxlint-disable effecttsgo/node-builtin-import -- Two real offline desktop backends, isolated in a temporary test profile.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Net from "@t3tools/shared/Net";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthStandardClientScopes,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeTimersPromises from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import { buildHostConfig } from "./EchoHostServices.ts";
import { createHost, hostPaths, initializeRegistry, type Host } from "./EchoHostRegistry.ts";

function launchConfig(stateDir: string, host: Host, backendEntryPath: string) {
  // Restrict PATH to the runtime and system utilities. No user agent executable or login shell.
  const git = process.env.PATH?.split(NodePath.delimiter).find((dir) =>
    NodeFS.existsSync(NodePath.join(dir, process.platform === "win32" ? "git.exe" : "git")),
  );
  const path = [
    git,
    NodePath.dirname(process.execPath),
    process.platform === "win32"
      ? NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32")
      : "/usr/bin",
  ]
    .filter(Boolean)
    .join(NodePath.delimiter);
  return Effect.runPromise(
    buildHostConfig(
      host,
      { stateDir, backendEntryPath, isPackaged: false, compileCachePath: "" },
      { ...process.env, PATH: path },
    ).pipe(Effect.provide(Layer.merge(Net.layer, NodeCrypto.layer))),
  );
}

it("rotates independent per-host credentials and never reuses a primary home", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-launch-"));
  try {
    initializeRegistry(dir);
    const a = createHost(dir, { kind: "create", name: "One" });
    const b = createHost(dir, { kind: "create", name: "Two" });
    const one = await launchConfig(dir, a, "fixture");
    const two = await launchConfig(dir, b, "fixture");
    expect(one.extendEnv).toBe(false);
    expect(one.bootstrap.t3Home).not.toEqual(two.bootstrap.t3Home);
    expect(one.bootstrap.desktopBootstrapToken === two.bootstrap.desktopBootstrapToken).toBe(false);
    expect(one.bootstrap.desktopBootstrapSecret === two.bootstrap.desktopBootstrapSecret).toBe(
      false,
    );
    expect(
      (await Effect.runPromise(one.currentBootstrapToken!)) === one.bootstrap.desktopBootstrapToken,
    ).toBe(true);
    expect(one.bootstrap.host).toEqual("127.0.0.1");
    expect(one.args).toEqual(["fixture", "--bootstrap-fd", "3"]);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

type Config = Awaited<ReturnType<typeof launchConfig>>;
const request = (input: HttpClientRequest.HttpClientRequest) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* HttpClient.execute(input);
      return { status: response.status, text: yield* response.text };
    }).pipe(Effect.provide(NodeHttpClient.layerUndici)),
  );
async function exchange(config: Config, token: string) {
  const response = await request(
    HttpClientRequest.post(new URL("/oauth/token", config.httpBaseUrl)).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: AuthTokenExchangeGrantType,
        subject_token_type: AuthEnvironmentBootstrapTokenType,
        subject_token: token,
        requested_token_type: AuthAccessTokenType,
        scope: AuthStandardClientScopes.join(" "),
      }),
    ),
  );
  if (response.status === 200) {
    const access = JSON.parse(response.text).access_token;
    const hello = await request(
      HttpClientRequest.post(new URL("/api/echo/rpc", config.httpBaseUrl)).pipe(
        HttpClientRequest.bearerToken(access),
        HttpClientRequest.bodyJsonUnsafe({ method: "echo.hello", payload: {} }),
      ),
    );
    expect(hello.status).toBe(200);
    expect(JSON.parse(hello.text).result.masterEnvironmentId).toBe(
      config.env.T3CODE_DESKTOP_HOST_SCOPE,
    );
  }
  return response.status;
}

// Run after building the server, with ECHO_DESKTOP_SMOKE_SERVER pointing at dist/bin.mjs.
it.runIf(process.env.ECHO_DESKTOP_SMOKE_SERVER)(
  "authenticates two live independent servers and rejects the other host's credential",
  async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-host-smoke-"));
    const children: NodeChildProcess.ChildProcess[] = [];
    try {
      initializeRegistry(dir);
      async function launch(name: string) {
        const host = createHost(dir, { kind: "create", name });
        const config = await launchConfig(dir, host, process.env.ECHO_DESKTOP_SMOKE_SERVER!);
        const child = NodeChildProcess.spawn(config.executablePath, config.args, {
          cwd: config.cwd,
          env: {
            ...config.env,
            T3CODE_TELEMETRY_ENABLED: "false",
            T3CODE_DEV_MANAGED_POLICY_PATH: NodePath.join(dir, "test-policy.json"),
            NO_UPDATE_NOTIFIER: "1",
          },
          stdio: ["ignore", "ignore", "ignore", "pipe", "pipe", "pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        children.push(child);
        const input = child.stdio[3];
        if (!(input instanceof NodeStream.Writable))
          throw new Error("Missing desktop bootstrap channel");
        input.end(JSON.stringify(config.bootstrap) + "\n");
        for (let attempt = 0; attempt < 250; attempt++) {
          if (child.exitCode !== null) throw new Error("Server exited with code " + child.exitCode);
          const response = await request(
            HttpClientRequest.get(new URL("/.well-known/t3/environment", config.httpBaseUrl)),
          ).catch(() => undefined);
          if (response?.status === 200 && NodeFS.existsSync(hostPaths(dir, host).database)) {
            const descriptor = JSON.parse(response.text);
            expect(descriptor.environmentId).toBe(host.id);
            return config;
          }
          await NodeTimersPromises.setTimeout(100);
        }
        throw new Error("Desktop service did not start");
      }
      const [a, b] = await Promise.all([launch("One"), launch("Two")]);
      expect(await exchange(a, a.bootstrap.desktopBootstrapToken)).toBe(200);
      expect(await exchange(b, b.bootstrap.desktopBootstrapToken)).toBe(200);
      expect([400, 401, 403]).toContain(await exchange(a, b.bootstrap.desktopBootstrapToken));
      expect([400, 401, 403]).toContain(await exchange(b, a.bootstrap.desktopBootstrapToken));
    } finally {
      await Promise.all(
        children.map(
          (child) =>
            new Promise<void>((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolve();
              child.once("exit", () => resolve());
              child.kill();
            }),
        ),
      );
      NodeFS.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
