import { strict as assert } from "node:assert";

/** Exercise native one-time grants and live session invalidation on a disposable Master. */
export async function verifyWorkspaceAccess(
  baseUrl: string,
  adminCookie: string,
  target: { spaceId: string; environmentId: string; projectId: string },
) {
  const rpc = async (cookie: string, method: string, payload: object = {}, status = 200) => {
    const result = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ method, payload }),
    });
    assert.equal(result.status, status, `Unexpected status for ${method}`);
    return (await result.json()).result;
  };
  const issued = await rpc(adminCookie, "echo.fleet.enrolDevice", {
    mutationId: "smoke_enrol_1",
    label: "Smoke Phone",
  });
  assert.equal(issued.credentials.length, 1);
  const master = issued.credentials[0];
  assert.ok(Date.parse(master.expiresAt) > Date.now());
  const pairing = new URL(master.pairingUrl);
  assert.equal(pairing.search, "");
  const credential = new URLSearchParams(pairing.hash.slice(1)).get("token");
  assert.ok(credential);
  const pair = () =>
    fetch(`${baseUrl}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential }),
    });
  const login = await pair();
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(login.ok && cookie, "Device invitation must create a native browser session");
  assert.equal((await pair()).ok, false, "A device invitation must be single-use");
  const hello = await rpc(cookie, "echo.hello");
  assert.deepEqual(hello.permissions.toSorted(), ["orchestration:operate", "orchestration:read"]);
  assert.equal(hello.canAddMachine, false);
  const sessionState = async (session: string) =>
    (await fetch(`${baseUrl}/api/auth/session`, { headers: { cookie: session } })).json();
  const deviceState = await sessionState(cookie);
  assert.equal(deviceState.echoDeviceGrant, true);
  assert.deepEqual(deviceState.permissions.toSorted(), hello.permissions.toSorted());
  assert.equal((await sessionState(adminCookie)).echoDeviceGrant, undefined);
  await rpc(cookie, "echo.workspace.update", { name: "Denied", icon: null }, 403);
  const beforeDeniedGrant = await rpc(adminCookie, "echo.spaces.inspectAccess", target);
  const projectAccess = await rpc(cookie, "echo.spaces.inspectAccess", target);
  assert.deepEqual(projectAccess.user, { canReadFiles: false, canManage: false, canOperate: true });
  assert.equal(projectAccess.revision, null);
  await rpc(
    cookie,
    "echo.spaces.setFileAccess",
    {
      ...target,
      mutationId: "audit-device-grant",
      workspaceRoot: projectAccess.workspaceRoot,
      expectedRevision: null,
      projectCreatedAt: projectAccess.projectCreatedAt,
      policy: { wholeProject: true, locations: [] },
    },
    403,
  );
  const afterDeniedGrant = await rpc(adminCookie, "echo.spaces.inspectAccess", target);
  assert.equal(afterDeniedGrant.revision, beforeDeniedGrant.revision);
  assert.deepEqual(afterDeniedGrant.policy, beforeDeniedGrant.policy);
  assert.equal(afterDeniedGrant.approvedRoot, beforeDeniedGrant.approvedRoot);
  await rpc(cookie, "echo.fleet.enrolDevice", { label: "Denied" }, 403);
  const connection = await fetch(`${baseUrl}/api/echo/events`, {
    headers: { cookie },
    signal: AbortSignal.timeout(10_000),
  });
  assert.ok(connection.ok && connection.body);
  const reader = connection.body.getReader();
  assert.equal((await reader.read()).done, false);
  const revoked = await rpc(adminCookie, "echo.fleet.revokeDevice", {
    mutationId: "smoke_revoke_1",
    deviceId: issued.device.id,
  });
  assert.deepEqual(revoked, { revoked: true, failedWorkerIds: [] });
  await rpc(cookie, "echo.hello", {}, 401);
  // Drain any last frames already in-flight. The deadline rejects a stream
  // that stays subscribed after the native session is revoked.
  while (!(await reader.read()).done) {
    /* drain */
  }
  assert.equal(
    (await rpc(adminCookie, "echo.hello")).masterEnvironmentId,
    hello.masterEnvironmentId,
  );
  console.log(
    "[smoke] PASS: Device grants are scoped, single-use and revocable, including live streams.",
  );
}
