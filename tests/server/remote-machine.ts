/**
 * Opt-in physical integration test. After overlay:sync, run
 * node tests/server/remote-machine.ts user@host /absolute/path/to/t3
 *
 * Requires an already trusted SSH host, Linux, Python 3 and a standalone stock
 * T3 binary. No external listeners, real profiles, projects or provider turns.
 */
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnvironmentId } from "../../.build/t3code/packages/echo-contracts/src/index.ts";
import {
  OrchestrationEngine,
  T3GatewayLive,
  type EchoHost,
} from "../../.build/t3code/packages/echo-server/src/index.ts";
import {
  AuthTokenExchangeGrantType,
  AuthEnvironmentBootstrapTokenType,
  AuthAccessTokenType,
  WS_METHODS,
  type AuthAccessStreamSnapshotEvent,
} from "../../.build/t3code/packages/contracts/src/index.ts";
import {
  executionLabel,
  matchExecutionSession,
} from "../../overlay/web/src/echo/fleet/executionReceipts.ts";
import { getFreePort, observeMaster } from "../../scripts/shared/server-process.ts";

const [target, executable, scratch = "/tmp"] = process.argv.slice(2);
if (
  !target ||
  !/^[\w][\w.@-]*$/u.test(target) ||
  !executable ||
  !/^\/[\w./-]+$/u.test(executable) ||
  !/^\/tmp(?:\/echo-check\.[a-zA-Z0-9]+)?$/u.test(scratch)
)
  throw new Error("Provide an SSH destination and absolute path to the standalone T3 binary.");

const port = await getFreePort();
const remotePort = randomInt(32000, 60000);
// The SSH session owns the child. EOF, timeout or test failure all run the
// same cleanup. Neither credentials nor process output reach the test logs.
const runner = `
import os, select, signal, subprocess, sys, tempfile
os.umask(0o077)
with tempfile.TemporaryDirectory(prefix="echo-machine-", dir=os.getcwd()) as home:
    env = dict(HOME=home, TMPDIR=home, PATH="/usr/bin:/bin", LANG="C.UTF-8",
               T3CODE_HOME=home+"/t3", ECHO_ENABLED="0", T3CODE_NO_BROWSER="1",
               XDG_CONFIG_HOME=home+"/config", XDG_CACHE_HOME=home+"/cache",
               XDG_STATE_HOME=home+"/state", XDG_DATA_HOME=home+"/data",
               T3CODE_TELEMETRY_ENABLED="false", T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD="false",
               T3CODE_DEV_MANAGED_POLICY_PATH=home+"/policy.json", DO_NOT_TRACK="1")
    child = subprocess.Popen(["${executable}", "--base-dir", home+"/t3", "--host",
                              "127.0.0.1", "--port", "${remotePort}", "--no-browser"],
                             cwd=home, env=env, stdin=subprocess.DEVNULL, start_new_session=True)
    try:
        for i in range(150):
            if child.poll() is not None:
                sys.exit(1)
            if select.select([sys.stdin], [], [], 1)[0]:
                break
    finally:
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
            try: child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
`;
const remote = spawn(
  "ssh",
  [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ConnectTimeout=10",
    "-L",
    `127.0.0.1:${port}:127.0.0.1:${remotePort}`,
    target,
    `cd ${scratch} && env -i PATH=/usr/bin:/bin /usr/bin/python3 -u -c '${runner}'`,
  ],
  { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
);
const closed = once(remote, "close");
const started = observeMaster(remote);
const home = mkdtempSync(join(tmpdir(), "echo-machine-"));
const secrets = new Map<string, string>();
const host: EchoHost = {
  echoHome: home,
  masterEnvironmentId: "test-master" as EnvironmentId,
  masterLoopbackUrl: "http://127.0.0.1",
  getMasterLoopbackToken: async () => {
    throw new Error("No master credential in this fixture.");
  },
  registerOrchestratorMcp: async () => {
    throw new Error("Provider access is disabled.");
  },
  revokeMasterSession: async () => false,
  getSecret: async (key: string) => secrets.get(key) ?? null,
  setSecret: async (key: string, value: string) => {
    secrets.set(key, value);
  },
  deleteSecret: async (key: string) => {
    secrets.delete(key);
  },
};
const engine = new OrchestrationEngine({ host, dbPath: ":memory:", disableBackgroundTimers: true });
const baseUrl = `http://127.0.0.1:${port}`;
async function request(
  path: string,
  headers: Record<string, string>,
  body?: unknown,
  expected = 200,
) {
  const response = await fetch(baseUrl + path, {
    method: body === undefined ? "GET" : "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status !== expected)
    throw new Error(`${path} returned ${response.status}, expected ${expected}`);
  return response;
}

let cleanExit = false;
try {
  const credential = await started.waitForPairing().catch(() => {
    throw new Error("Stock T3 startup failed. Check the SSH host and executable.");
  });
  const login = await fetch(baseUrl + "/oauth/token", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      grant_type: AuthTokenExchangeGrantType,
      subject_token_type: AuthEnvironmentBootstrapTokenType,
      requested_token_type: AuthAccessTokenType,
      subject_token: credential,
      client_label: "Isolated administrator",
    }),
  });
  if (!login.ok) throw new Error("Missing isolated administrator session.");
  const admin = (await login.json()).access_token;
  if (!admin) throw new Error("Missing isolated administrator credential.");
  const adminHeaders = { authorization: "Bearer " + admin };
  const { environmentId } = await (await request("/.well-known/t3/environment", {})).json();
  const scopes = ["orchestration:read", "orchestration:operate"];
  const device = await (
    await request("/api/auth/pairing-token", adminHeaders, {
      label: "Independent browser",
      scopes,
    })
  ).json();
  const browser = await request("/api/auth/browser-session", {}, { credential: device.credential });
  const cookie = browser.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Missing isolated browser session.");
  const label = executionLabel(randomUUID());
  const link = await (
    await request("/api/auth/pairing-token", adminHeaders, { label, scopes })
  ).json();
  const url = `${baseUrl}/pair#token=${encodeURIComponent(link.credential)}`;
  engine.enrolment.ensureMasterEnvironment();
  const worker = await engine.enrolment.addWorker("test", url, undefined, environmentId);
  const token = secrets.get(worker.sessionSecretRef);
  if (!token || worker.environmentId !== environmentId)
    throw new Error("Worker identity mismatch.");
  const authorization = "Bearer " + token;
  const current = await (await request("/api/auth/session", { authorization })).json();
  if (
    !current.authenticated ||
    current.permissions?.length !== scopes.length ||
    !scopes.every((scope) => current.permissions.includes(scope))
  )
    throw new Error("Invalid execution permissions.");
  await request("/api/auth/pairing-token", { authorization }, { label: "Must fail", scopes }, 403);
  await engine.gateway.pollShellDelta(environmentId, 0);
  console.log("PASS Identity, scoped enrollment, shell access, administrative denial");
  if (
    (await engine.enrolment.removeWorker("test", environmentId)) ||
    engine.store.fleet.getEnvironment(environmentId)?.status !== "revocation_pending"
  )
    throw new Error("Stock T3 connection was not marked for remote cleanup.");
  // Use the same scoped match as the issuing device. The workspace never
  // receives the independently authenticated administrator's token.
  const nativeClient = new T3GatewayLive(host, engine.store);
  const access = await nativeClient.callMachineWsRpc<AuthAccessStreamSnapshotEvent>(
    baseUrl,
    admin,
    WS_METHODS.subscribeAuthAccess,
    {},
    { firstChunkOnly: true },
  );
  if (access.type !== "snapshot") throw new Error("Missing access snapshot.");
  const targetSession = matchExecutionSession(access.payload.clientSessions, [label]);
  if (!targetSession) throw new Error("Execution session could not be matched safely.");
  const result = await (
    await request("/api/auth/clients/revoke", adminHeaders, {
      sessionId: targetSession.sessionId,
    })
  ).json();
  if (!result.revoked) throw new Error("Stock T3 failed to revoke execution credential.");
  await engine.enrolment.retryPendingRevocations();
  if (engine.store.fleet.getEnvironment(environmentId)?.status !== "removed" || secrets.size)
    throw new Error("Revoked worker was not cleaned up.");
  if (!(await (await request("/api/auth/session", { cookie })).json()).authenticated)
    throw new Error("Revocation affected the independent client session.");
  if (!(await (await request("/api/auth/session", adminHeaders)).json()).authenticated)
    throw new Error("Revocation affected the administrator session.");
  console.log("PASS Targeted cleanup, independent browser and administrator sessions");
} finally {
  remote.stdin.end();
  engine.stop();
  rmSync(home, { recursive: true, force: true });
  const [status] = await closed;
  cleanExit = status === 0;
}
if (!cleanExit) throw new Error("SSH worker did not exit cleanly.");
