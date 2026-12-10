import {
  createHttpEchoTransport,
  type EchoTransport,
  type EchoTransportAuthContext,
} from "@echo/client-runtime/connection";
import { ECHO_RPC_METHODS, type EchoHello, type EnvironmentId } from "@echo/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { EchoLocalRole, EchoMasterProbeInfo } from "./stores/echoMasterStore";
import {
  ManagedRelay,
  appAtomRegistry,
  connectionAtomRuntime,
  createRuntimeCommand,
  isLocalEnvironmentDisabled,
  readDesktopPrimaryBearerToken,
  readPreparedConnection,
  readPrimaryEnvironmentId,
  resolvePrimaryEnvironmentHttpUrl,
  runAtomCommand,
  type PreparedConnection,
} from "./t3";

const ECHO_PROBE_TIMEOUT_MS = 8_000;

const signDpopProofCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "echo:sign-dpop-proof",
  execute: Effect.fn("echo.master.signDpopProof")(function* (input: {
    readonly method: "GET" | "POST";
    readonly url: string;
    readonly accessToken: string;
  }) {
    const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
    if (Option.isNone(signer)) {
      return null;
    }
    return yield* signer.value.createProof(input).pipe(Effect.orElseSucceed(() => null));
  }),
});

export function readDesktopEchoLocalRole(): EchoLocalRole {
  if (typeof window === "undefined") {
    return "master";
  }
  const bridge = window.desktopBridge;
  if (bridge?.getEchoLocalRole) {
    try {
      return bridge.getEchoLocalRole();
    } catch {
      // fall back to localEnvironmentEnabled
    }
  }
  return isLocalEnvironmentDisabled() ? "off" : "master";
}

function isSameOriginBrowserUrl(httpBaseUrl: string): boolean {
  if (
    typeof window === "undefined" ||
    window.desktopBridge !== undefined ||
    !window.location.origin.startsWith("http")
  ) {
    return false;
  }
  try {
    return new URL(httpBaseUrl).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function resolveFallbackPrimaryBaseUrl(): string {
  if (typeof window === "undefined") {
    return "";
  }
  try {
    return resolvePrimaryEnvironmentHttpUrl("/").replace(/\/+$/u, "");
  } catch (error) {
    if (
      error instanceof Error &&
      error.name === "PrimaryEnvironmentProtocolUnsupportedError"
    ) {
      throw new Error("Waiting for local Echo Master backend...", { cause: error });
    }
    if (
      window.desktopBridge === undefined &&
      window.location.origin.startsWith("http")
    ) {
      return "";
    }
    throw error;
  }
}

async function resolveAuthForPreparedConnection(
  prepared: PreparedConnection,
  context: EchoTransportAuthContext,
): Promise<{
  readonly credentials: RequestCredentials;
  readonly headers: Record<string, string>;
}> {
  const auth = prepared.httpAuthorization;
  if (auth === null) {
    if (isSameOriginBrowserUrl(prepared.httpBaseUrl)) {
      return { credentials: "include", headers: {} };
    }
    if (
      prepared.target._tag === "PrimaryConnectionTarget" &&
      typeof window !== "undefined" &&
      window.desktopBridge !== undefined
    ) {
      const token = await readDesktopPrimaryBearerToken();
      return {
        credentials: "omit",
        headers: token ? { authorization: `Bearer ${token}` } : {},
      };
    }
    return { credentials: "include", headers: {} };
  }

  if (auth._tag === "Bearer") {
    return {
      credentials: "omit",
      headers: { authorization: `Bearer ${auth.token}` },
    };
  }

  // DPoP authorization (signed per HTTP method + URL)
  const result = await runAtomCommand(
    appAtomRegistry,
    signDpopProofCommand,
    {
      method: context.method,
      url: context.url,
      accessToken: auth.accessToken,
    },
    { label: signDpopProofCommand.label, reportFailure: false, reportDefect: false },
  );
  const proof = result._tag === "Success" ? result.value : null;
  if (!proof) {
    throw new Error("Could not sign DPoP authorization proof for remote Echo Master.");
  }
  return {
    credentials: "omit",
    headers: {
      authorization: `DPoP ${auth.accessToken}`,
      dpop: proof,
    },
  };
}

/**
 * Creates a live Echo HTTP + SSE transport targeting a specific T3 environment (local, direct remote
 * VPS, Tailscale Serve, SSH tunnel, or DPoP-authenticated server).
 */
export function createEnvironmentEchoTransport(
  environmentId: EnvironmentId,
  label: string,
): EchoTransport {
  const getPreparedOrThrow = (): PreparedConnection => {
    const prepared = readPreparedConnection(environmentId);
    if (!prepared) {
      throw new Error(`Waiting for ${label} connection…`);
    }
    return prepared;
  };

  return createHttpEchoTransport({
    getBaseUrl: () => getPreparedOrThrow().httpBaseUrl.replace(/\/+$/u, ""),
    getCredentials: () => {
      const prepared = readPreparedConnection(environmentId);
      if (!prepared) return "omit";
      if (prepared.httpAuthorization !== null) return "omit";
      if (
        prepared.target._tag === "PrimaryConnectionTarget" &&
        typeof window !== "undefined" &&
        window.desktopBridge !== undefined
      ) {
        return "omit";
      }
      return "include";
    },
    getAuthHeaders: async (context) => {
      const prepared = getPreparedOrThrow();
      const resolved = await resolveAuthForPreparedConnection(prepared, context);
      return resolved.headers;
    },
  });
}

/**
 * Stable transport for the local primary environment that seamlessly transitions from initial
 * bootstrap fallback (`resolvePrimaryEnvironmentHttpUrl`) to T3's hydrated `PreparedConnection`
 * without remounting `EchoConnection` or duplicating the initial snapshot/SSE stream.
 */
export function createPrimaryEchoTransport(): EchoTransport {
  const isSameOriginFallback = (): boolean =>
    typeof window !== "undefined" &&
    window.desktopBridge === undefined &&
    window.location.origin.startsWith("http") &&
    (() => {
      try {
        return new URL(resolvePrimaryEnvironmentHttpUrl("/")).origin === window.location.origin;
      } catch {
        return true;
      }
    })();

  const getPrimaryPrepared = (): PreparedConnection | null => {
    const primaryId = readPrimaryEnvironmentId();
    return primaryId ? readPreparedConnection(primaryId) : null;
  };

  return createHttpEchoTransport({
    getBaseUrl: () => {
      const prepared = getPrimaryPrepared();
      if (prepared) {
        return prepared.httpBaseUrl.replace(/\/+$/u, "");
      }
      return resolveFallbackPrimaryBaseUrl();
    },
    getCredentials: () => {
      const prepared = getPrimaryPrepared();
      if (prepared) {
        if (prepared.httpAuthorization !== null) return "omit";
        if (
          prepared.target._tag === "PrimaryConnectionTarget" &&
          typeof window !== "undefined" &&
          window.desktopBridge !== undefined
        ) {
          return "omit";
        }
        return "include";
      }
      return isSameOriginFallback() ? "include" : "omit";
    },
    getAuthHeaders: async (context) => {
      const prepared = getPrimaryPrepared();
      if (prepared) {
        const resolved = await resolveAuthForPreparedConnection(prepared, context);
        return resolved.headers;
      }
      if (isSameOriginFallback()) {
        return {};
      }
      const token = await readDesktopPrimaryBearerToken();
      return token ? { authorization: `Bearer ${token}` } : {};
    },
  });
}

/**
 * Transport used when no Echo Master is configured or connected (e.g. Desktop in Client-only or
 * Worker mode with no remote VPS added yet). Avoids hammering loopback with failed fetches.
 */
export function createUnavailableEchoTransport(reason: string): EchoTransport {
  return {
    call: async () => {
      throw new Error(reason);
    },
    subscribe: (_since, _onEvent, onError) => {
      onError(new Error(reason));
      return () => undefined;
    },
  };
}

/**
 * Probes a connected T3 environment to verify whether Echo Master is mounted on `/api/echo/rpc`.
 * Distinguishes Echo Master servers from stock T3 Code / Worker-mode servers (`ECHO_ENABLED=0`).
 */
export async function probeEnvironmentEchoMaster(
  environmentId: EnvironmentId,
): Promise<EchoMasterProbeInfo> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) {
    return {
      status: "offline",
      reason: "Environment is not connected yet.",
      checkedAt: Date.now(),
    };
  }

  const baseUrl = prepared.httpBaseUrl.replace(/\/+$/u, "");
  const url = `${baseUrl}/api/echo/rpc`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ECHO_PROBE_TIMEOUT_MS);

  try {
    const auth = await resolveAuthForPreparedConnection(prepared, { method: "POST", url });
    const response = await fetch(url, {
      method: "POST",
      credentials: auth.credentials,
      headers: {
        "content-type": "application/json",
        ...auth.headers,
      },
      body: JSON.stringify({ method: ECHO_RPC_METHODS.hello, payload: {} }),
      signal: controller.signal,
    });

    if (response.status === 404 || response.status === 405) {
      return {
        status: "worker_only",
        reason: "Echo Master is disabled on this server (Worker mode / stock T3 Code).",
        checkedAt: Date.now(),
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        status: "auth_error",
        reason: "Session is not authorized to reach Echo on this server.",
        checkedAt: Date.now(),
      };
    }

    if (!response.ok) {
      return {
        status: "offline",
        reason: `Server returned HTTP ${response.status}.`,
        checkedAt: Date.now(),
      };
    }

    const envelope = (await response.json()) as {
      readonly ok?: boolean;
      readonly result?: EchoHello;
      readonly error?: { readonly reason?: string };
    };
    if (envelope.ok && envelope.result?.masterEnvironmentId) {
      return {
        status: "master",
        masterEnvironmentId: envelope.result.masterEnvironmentId,
        checkedAt: Date.now(),
      };
    }
    return {
      status: "offline",
      reason: envelope.error?.reason ?? "Unexpected response from Echo RPC.",
      checkedAt: Date.now(),
    };
  } catch (error) {
    return {
      status: "offline",
      reason: error instanceof Error ? error.message : String(error),
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}
