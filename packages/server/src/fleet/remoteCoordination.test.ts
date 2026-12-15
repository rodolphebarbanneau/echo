import { describe, expect, it } from "vite-plus/test";
import { AuthFilesystemReadScope } from "@t3tools/contracts";
import type { ProjectId } from "@echo/contracts";
import { WORKER_REPORT_JSON_SCHEMA } from "@echo/contracts";
import { prepareWorkerEffect } from "../engine/workerDispatch.ts";
import { epochMillis, isoAt } from "../time.ts";
import { dropReply } from "./loopbackT3.fixture.ts";
import { barrier, projectId, setup, threadId, worker } from "./remoteCoordination.fixture.ts";

describe("linked T3 workers", () => {
  it("reports an unavailable verified file reader even when stock T3 grants filesystem access", async () => {
    const server = await worker("stock", "0.1.16", { additionalScopes: [AuthFilesystemReadScope] });
    const h = setup();
    try {
      const environmentId = await h.connect(server);
      const source = await h.gateway.openInspection(h.space.id, environmentId, projectId);
      server.state.files.set("README.md", "native contents");
      await expect(source.checkFileSupport()).rejects.toMatchObject({ status: "unverifiable" });
      await expect(source.readFile("README.md")).rejects.toMatchObject({ status: "unverifiable" });
      expect(server.requests.filter(({ url }) => url === "/api/echo/project-file")).toHaveLength(2);
      expect(server.requests.some(({ url }) => url === "/api/auth/websocket-ticket")).toBe(false);
    } finally {
      h.close();
    }
  });

  it("binds a delayed projection and a delayed acknowledgement on different machines with identical native IDs", async () => {
    const left = await worker("left", "0.1.14");
    const right = await worker("right", "custom");
    const ack = barrier();
    const history = barrier();
    right.state.pause.set("receipt", ack);
    const h = setup();
    try {
      const a = await h.connect(left);
      const b = await h.connect(right);
      const idA = h.reserve(a);
      const idB = h.reserve(b);
      await h.deliveries.dispatch(idA);
      expect(h.receipt(idA)).toMatchObject({ state: "waiting", run_id: null });
      expect(left.commands[0]).not.toHaveProperty("outputSchema");
      const sending = h.deliveries.dispatch(idB);
      await ack.entered;
      expect(right.commands[0]?.outputSchema).toEqual(WORKER_REPORT_JSON_SCHEMA);
      const messageA = String(left.commands[0]?.messageId);
      const messageB = String(right.commands[0]?.messageId);
      // Another environment must not claim A's accepted message even when
      // both its message id and the run id appear in that history.
      right.state.runs.push(
        { messageId: messageA, text: "Other owner" },
        { messageId: messageB, text: "Right finished" },
      );
      await h.mirror.pollEnvironment(b);
      expect(h.receipt(idA)?.run_id).toBeNull();
      // Even if the post-acceptance read fails, the capture already on
      // disk must be reconciled in the same transaction as the receipt.
      right.state.offline = true;
      ack.resume();
      await sending;
      expect(h.receipt(idB)).toMatchObject({ state: "waiting", run_id: "2", observed_run_id: "2" });
      left.state.offline = true;
      await h.mirror.pollEnvironment(a);
      expect(h.store.fleet.getEnvironment(a)?.status).toBe("retrying");
      left.state.offline = false;
      left.state.runs.push(
        { messageId: messageA, text: "Left finished" },
        { messageId: "unrelated", text: "Different turn" },
      );
      h.store.database.db
        .prepare("UPDATE action_delivery SET updated_at=? WHERE id=?")
        .run(isoAt(epochMillis() - 60 * 60_000), idA);
      // Maintenance can run after the shell reports completion but before
      // the worker's history page arrives. That is not a missing reply.
      left.state.pause.set("/api/orchestration/threads/" + threadId + "/bounded", history);
      const poll = h.mirror.pollEnvironment(a);
      await history.entered;
      h.deliveries.reconcile();
      expect(h.receipt(idA)?.state).toBe("waiting");
      history.resume();
      await poll;
      h.deliveries.reconcile();
      expect(h.receipt(idA)).toMatchObject({
        state: "completed",
        run_id: "1",
        observed_run_id: "1",
      });
      expect(h.receipt(idB)?.state).toBe("completed");
      expect(h.mirror.getThreadShell(a, threadId)?.latestReply).toBe("Different turn");
      expect(h.mirror.getThreadShell(b, threadId)?.latestReply).toBe("Right finished");
      expect(left.commands).toHaveLength(1);
      expect(right.commands).toHaveLength(1);
    } finally {
      ack.resume();
      history.resume();
      h.close();
    }
  });

  it("discards a late shell from the previous pairing and prevents an A to B to A move during ticket acquisition", async () => {
    const old = await worker("old", "0.1.16");
    const replacement = await worker("replacement", "0.1.16", { identity: old.environmentId });
    const shell = barrier();
    const ticket = barrier();
    old.state.pause.set("/api/orchestration/shell", shell);
    old.state.runs.push({ messageId: "past", text: "Past connection" });
    replacement.state.runs.push({ messageId: "live", text: "Current connection" });
    const h = setup();
    try {
      const environmentId = await h.connect(old);
      const past = h.mirror.pollEnvironment(environmentId);
      await shell.entered;
      await h.enrolment.addWorker("test", replacement.pairingUrl);
      const current = await h.mirror.pollEnvironment(environmentId);
      expect(current).toHaveLength(1);
      shell.resume();
      expect(await past).toEqual([]);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBe(
        "Current connection",
      );
      replacement.state.pause.set("/api/auth/websocket-ticket", ticket);
      const pending = h.gateway.executeEffect(
        prepareWorkerEffect({
          kind: "send_message",
          environmentId,
          threadId,
          message: "Old authorization",
        }),
        "stale",
      );
      await ticket.entered;
      const other = h.store.createSpace({ actor: "test", name: "Other", color: "#456" });
      for (const spaceId of [other.id, h.space.id]) {
        h.store.assignThread("test", {
          environmentId,
          threadId,
          mode: "move",
          spaceId,
          expectedRevision: h.store.getThreadAssignment(environmentId, threadId)!.revision,
        });
      }
      ticket.resume();
      await expect(pending).rejects.toThrow(/assignment changed/);
      expect(replacement.commands).toEqual([]);
      expect(h.mirror.listThreadShells()[0]?.latestReply).toBeUndefined();
    } finally {
      ticket.resume();
      shell.resume();
      h.close();
    }
  });

  it("does not return an old digest across same-address re-pairing", async () => {
    const server = await worker("reconnect", "0.1.16");
    const read = barrier();
    server.state.runs.push({ messageId: "first", text: "Stale response" });
    const h = setup();
    try {
      const environmentId = await h.connect(server);
      const prior = h.store.fleet.getEnvironment(environmentId)!;
      server.state.pause.set("/api/orchestration/threads/" + threadId + "/bounded", read);
      const digest = h.gateway.readThreadDigest(environmentId, threadId, 512);
      await read.entered;
      const next = await h.enrolment.addWorker("test", server.pairingUrl);
      expect(next.endpointUrl).toBe(prior.endpointUrl);
      expect(next.sessionSecretRef).not.toBe(prior.sessionSecretRef);
      read.resume();
      await expect(digest).rejects.toThrow(/connection or assignment changed/);
      server.state.runs.push({ messageId: "next", text: "Live response" });
      await h.mirror.pollEnvironment(environmentId);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBe("Live response");
    } finally {
      read.resume();
      h.close();
    }
  });

  it.each([
    ["lost", dropReply],
    ["malformed", { ok: true }],
  ] as const)("marks a %s WS acknowledgement for review without redispatch", async (_, receipt) => {
    const server = await worker("ambiguous", "0.1.16");
    const h = setup();
    try {
      const environmentId = await h.connect(server);
      server.state.receipt = receipt;
      const id = h.reserve(environmentId);
      await h.deliveries.dispatch(id);
      h.deliveries.reconcile(true);
      await h.deliveries.dispatch(id);
      expect(h.receipt(id)).toMatchObject({ state: "needs_attention", observed_run_id: null });
      expect(h.store.actions.findActionByDedupeKey("delivery:" + id)?.status).toBe("open");
      expect(server.commands).toHaveLength(1);
    } finally {
      h.close();
    }
  });

  it("rejects cross-project reads, duplicate message associations and revoked worker grants", async () => {
    const server = await worker("scope", "0.1.16");
    const h = setup();
    try {
      const environmentId = await h.connect(server);
      const id = h.reserve(environmentId);
      await h.deliveries.dispatch(id);
      const messageId = String(server.commands[0]?.messageId);
      server.state.runs.push(
        { messageId, text: "First result" },
        { messageId, text: "Second result" },
      );
      server.state.projectionProject = "other-project" as ProjectId;
      expect(await h.mirror.pollEnvironment(environmentId)).toEqual([]);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBeUndefined();
      const send = () =>
        h.gateway.executeEffect(
          { kind: "send_message", threadId, environmentId, message: "Proceed" },
          "wrong-scope",
        );
      await expect(send()).rejects.toThrow(/assignment changed/);
      server.state.projectionProject = projectId;
      await h.mirror.pollEnvironment(environmentId);
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBe("Second result");
      expect(h.receipt(id)).toMatchObject({ state: "waiting", run_id: null });
      const env = h.store.fleet.getEnvironment(environmentId)!;
      h.store.fleet.saveEnvironment("test", { ...env, scopes: [] });
      expect(h.mirror.getThreadShell(environmentId, threadId)?.latestReply).toBeUndefined();
      await expect(send()).rejects.toThrow(/assignment changed/);
      expect(server.commands).toHaveLength(1);
      expect(await h.mirror.pollEnvironment(environmentId)).toEqual([]);
      expect(h.mirror.getThreadShell(environmentId, threadId)).toBeNull();
    } finally {
      h.close();
    }
  });
});
