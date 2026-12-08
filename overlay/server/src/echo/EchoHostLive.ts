import {
  AuthAdministrativeClientScopes,
  type AuthSessionId,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { EchoHost } from "@echo/server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";

/**
 * Sole adapter connecting `@echo/server` to the Master T3 Code server process (Spec 3.1, G14).
 * Implements `EchoHost` using T3's `ServerConfig`, `ServerEnvironment`, `EnvironmentAuth`, and `ServerSecretStore`.
 */
export const makeEchoHostLive = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const serverEnv = yield* ServerEnvironment.ServerEnvironment;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(services);

  const masterEnvironmentId: EnvironmentId = yield* serverEnv.getEnvironmentId;
  const configuredHome = yield* Config.option(Config.String("ECHO_HOME")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const echoHome = Option.match(configuredHome, {
    onNone: () => path.join(config.stateDir, "echo"),
    onSome: (val) => (val.trim().length > 0 ? val.trim() : path.join(config.stateDir, "echo")),
  });
  yield* fileSystem.makeDirectory(echoHome, { recursive: true }).pipe(Effect.ignore);

  const masterLoopbackUrl = `http://127.0.0.1:${config.port}`;
  let cachedLoopbackToken: string | null = null;

  const encodeSecretName = (key: string) => key.replace(/[^a-zA-Z0-9._-]/g, "_");

  const host: EchoHost = {
    echoHome,
    masterEnvironmentId,
    masterLoopbackUrl,

    getMasterLoopbackToken: async () => {
      if (cachedLoopbackToken) return cachedLoopbackToken;
      const issued = await runPromise(
        auth.issueSession({
          subject: "echo-master-loopback",
          label: "Echo Engine (Master loopback)",
          scopes: [...AuthAdministrativeClientScopes],
        }),
      );
      cachedLoopbackToken = issued.token;
      return cachedLoopbackToken;
    },

    getSecret: async (key) => {
      const name = encodeSecretName(key);
      const opt = await runPromise(secretStore.get(name));
      if (Option.isNone(opt)) return null;
      return new TextDecoder().decode(opt.value);
    },

    setSecret: async (key, value) => {
      const name = encodeSecretName(key);
      await runPromise(secretStore.set(name, new TextEncoder().encode(value)));
    },

    deleteSecret: async (key) => {
      const name = encodeSecretName(key);
      await runPromise(secretStore.remove(name));
    },

    registerOrchestratorMcp: async (input) => {
      // Write workspace-scoped `.mcp.json` pointing to Master's loopback `/api/echo/mcp` with per-project bearer token (I7, I10)
      const mcpConfigPath = path.join(input.workspacePath, ".mcp.json");
      const mcpConfig = {
        mcpServers: {
          echo: {
            type: "http",
            url: input.mcpUrl,
            headers: {
              Authorization: `Bearer ${input.bearerToken}`,
            },
          },
        },
      };
      await runPromise(
        fileSystem.makeDirectory(input.workspacePath, { recursive: true }).pipe(
          Effect.andThen(
            fileSystem.writeFileString(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`),
          ),
        ),
      );
    },

    revokeMasterSession: async (sessionId) => {
      return runPromise(auth.revokeSession(sessionId as AuthSessionId));
    },
  };

  return host;
});
