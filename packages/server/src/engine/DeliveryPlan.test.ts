// oxlint-disable effecttsgo/node-builtin-import -- Each restart uses an isolated SQLite workspace.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { DeliveryPlan, type DeliveryAdapter, type DeliveryStep } from "./DeliveryPlan.ts";

function fixture() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-plan-"));
  const open = () =>
    new OrchestrationStore(new OrchestrationDatabase(NodePath.join(dir, "db")), new ChangeFeed());
  let store = open();
  const space = store.createSpace({ actor: "test", name: "Team", color: "#123" });
  const attempts: string[] = [];
  const remote = new Map<string, DeliveryStep>();
  const offline = new Set<string>();
  const fail = new Set<string>();
  const uncertain = new Set<string>();
  let nextReady: Promise<void> | null = null;
  function adapter(capability: string): DeliveryAdapter {
    return {
      route: capability + "-local",
      capability,
      async ready() {
        const pending = nextReady;
        nextReady = null;
        if (pending) await pending;
        return !offline.has(capability);
      },
      async execute(step, stableKey) {
        expect(
          store.database.db
            .prepare("SELECT id FROM plan_attempt WHERE status='dispatching' AND digest=?")
            .get(stableKey),
        ).toBeTruthy();
        attempts.push(step.id);
        if (fail.has(step.id)) return { kind: "rejected", reason: "permission" };
        remote.set(step.id, step);
        if (uncertain.has(step.id)) throw new Error("post-accept timeout");
        return { kind: "accepted", reference: "canonical:" + step.id };
      },
      async verify(step) {
        const value = remote.get(step.id);
        if (!value || uncertain.has(step.id)) return null;
        return { ...value, reference: "canonical:" + step.id };
      },
    };
  }
  const plan = () =>
    new DeliveryPlan(store, space.id, "req")
      .register(adapter("file"))
      .register(adapter("calendar"))
      .register(adapter("mail"));
  onTestFinished(() => {
    store.database.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });
  return {
    plan,
    holdNextCheck() {
      const paused = Promise.withResolvers<void>();
      nextReady = paused.promise;
      return paused;
    },
    journal(id: string) {
      return store.database.db
        .prepare("SELECT status,reference FROM plan_attempt WHERE step_id=? ORDER BY id")
        .all(id);
    },
    restart() {
      store.database.close();
      store = open();
      return plan();
    },
    attempts,
    remote,
    offline,
    fail,
    uncertain,
  };
}
const step = (id: string, capability: string, dependencies: string[] = []): DeliveryStep => ({
  id,
  capability,
  dependencies,
  account: "alice",
  permission: capability + ":write",
  target: "public/" + id,
  revision: "1",
  payloadHash: "hash-" + id,
});
const allowed = { actor: "user:test", authorize: () => "allow" as const };
describe("durable delivery plans", () => {
  it("retires omitted work while retaining completed history and outstanding claims", async () => {
    const h = fixture();
    const keep = step("keep", "calendar");
    const plan = h.plan();
    plan.save([keep, ...["pending", "refused", "done", "uncertain"].map((id) => step(id, "file"))]);
    h.fail.add("refused");
    h.uncertain.add("uncertain");
    await plan.run({ ...allowed, selected: new Set(["refused", "done", "uncertain"]) });
    expect(plan.save([keep]).map((r) => [r.step.id, r.status, r.attemptCount])).toEqual([
      ["keep", "pending", 0],
      ["pending", "stopped", 0],
      ["refused", "stopped", 1],
      ["done", "verified", 1],
      ["uncertain", "unknown", 1],
    ]);
    h.uncertain.clear();
    h.fail.clear();
    const restored = h.restart();
    expect((await restored.run({ ...allowed, retry: true })).map((r) => r.status)).toEqual([
      "verified",
      "stopped",
      "stopped",
      "verified",
      "verified",
    ]);
    expect(h.attempts).toEqual(["refused", "done", "uncertain", "keep"]);
    expect(h.journal("refused")).toEqual([{ status: "failed", reference: null }]);
    expect(h.journal("uncertain")).toEqual([
      { status: "verified", reference: "canonical:uncertain" },
    ]);
  });

  it("retains explicit retry semantics across outages, policy changes, and restart", async () => {
    const h = fixture();
    const plan = h.plan();
    const spec = step("letter", "mail");
    plan.save([spec]);
    h.fail.add("letter");
    await plan.run(allowed);
    h.fail.clear();
    h.offline.add("mail");
    await plan.run(allowed);
    await plan.run({ ...allowed, reconcileOnly: true });
    await plan.run({ ...allowed, retry: true });
    h.offline.clear();
    await plan.run({ ...allowed, retry: true, authorize: () => "refuse" });
    const restored = h.restart();
    await restored.run(allowed);
    expect(restored.list()[0]).toMatchObject({ status: "failed", attemptCount: 1 });
    expect(h.attempts).toEqual(["letter"]);
    await restored.run({ ...allowed, retry: true });
    expect(h.journal("letter")).toEqual([
      { status: "failed", reference: null },
      { status: "verified", reference: "canonical:letter" },
    ]);
    expect(h.restart().list()[0]).toMatchObject({ status: "verified", attemptCount: 2 });
  });

  it("recovers an accepted reference and settles the same attempt after a failed local commit", async () => {
    const h = fixture();
    const plan = h.plan();
    plan.save([step("x", "file")]);
    await expect(
      plan.run({
        ...allowed,
        onVerified() {
          throw new Error("local interruption");
        },
      }),
    ).rejects.toThrow("local interruption");
    expect(h.journal("x")).toEqual([{ status: "accepted", reference: "canonical:x" }]);
    const receipts: number[] = [];
    await h.restart().run({
      ...allowed,
      onVerified(r) {
        receipts.push(r.attemptCount);
      },
    });
    expect(receipts).toEqual([1]);
    expect(h.journal("x")).toEqual([{ status: "verified", reference: "canonical:x" }]);
    expect(h.attempts).toEqual(["x"]);
  });

  it("rejects a stale retry when another claim returned the same failure", async () => {
    const h = fixture();
    const plan = h.plan();
    const spec = step("bill", "mail");
    plan.save([spec]);
    h.fail.add("bill");
    await plan.run(allowed);
    const hold = h.holdNextCheck();
    const stale = plan.run({ ...allowed, retry: true });
    await h.plan().run({ ...allowed, retry: true });
    hold.resolve();
    await expect(stale).rejects.toThrow("Plan changed");
    expect(h.attempts).toEqual(["bill", "bill"]);
    expect(h.restart().save([{ ...spec, revision: "2" }])[0]).toMatchObject({
      status: "pending",
      attemptCount: 2,
    });
  });

  it("does not reclassify a known rejection when another route delivered the result", async () => {
    const h = fixture();
    const spec = step("invite", "calendar");
    h.plan().save([spec]);
    h.fail.add("invite");
    await h.plan().run(allowed);
    h.remote.set(spec.id, spec);
    const [external] = await h.restart().run({ ...allowed, reconcileOnly: true });
    expect(external).toMatchObject({ status: "verified", attemptCount: 1 });
    expect(h.journal("invite")).toEqual([{ status: "failed", reference: null }]);
  });
  it.each(["file", "calendar"])(
    "seven allowed %s outputs survive partial failures and restart",
    async (cap) => {
      const h = fixture();
      const p = h.plan();
      p.save(Array.from({ length: 7 }, (_, i) => step(String(i + 1), cap)));
      h.fail.add("7");
      h.uncertain.add("6");
      expect((await p.run(allowed)).map((r) => r.status)).toEqual([
        ...Array(5).fill("verified"),
        "unknown",
        "failed",
      ]);
      const recovered = h.restart();
      h.uncertain.clear();
      h.fail.clear();
      await recovered.run(allowed);
      expect(h.attempts).toHaveLength(7);
      expect(
        (await recovered.run({ ...allowed, retry: true })).every((r) => r.status === "verified"),
      ).toBe(true);
      expect(h.attempts).toEqual(["1", "2", "3", "4", "5", "6", "7", "7"]);
    },
  );
  it("resumes a missing connection without repeating independent work, including a third adapter", async () => {
    const h = fixture();
    const p = h.plan();
    p.save([
      step("message", "mail", ["meeting"]),
      step("meeting", "calendar", ["notes"]),
      step("notes", "file"),
    ]);
    h.offline.add("calendar");
    expect((await p.run(allowed)).map((i) => i.detail)).toEqual([
      null,
      "connection",
      "prerequisite",
    ]);
    expect(h.attempts).toEqual(["notes"]);
    h.offline.clear();
    await h.restart().run(allowed);
    await h.plan().run(allowed);
    expect(h.attempts).toEqual(["notes", "meeting", "message"]);
  });
  it("groups shared authorizations without combining different accounts or permissions", async () => {
    const h = fixture();
    const p = h.plan();
    p.save([
      ...Array.from({ length: 7 }, (_, i) => step(String(i + 1), "file")),
      { ...step("8", "file"), account: "alice-work" },
      { ...step("9", "file"), permission: "publish" },
    ]);
    await p.run({ actor: "user:test", authorize: () => "ask" });
    const groups = h.restart().reviewGroups();
    expect(groups.map((g) => g.map((r) => r.step.id))).toEqual([
      ["1", "2", "3", "4", "5", "6", "7"],
      ["8"],
      ["9"],
    ]);
    await h.plan().run({
      actor: "user:test",
      authorize: () => "ask",
      approved: new Set(groups[0]!.map((r) => r.digest)),
    });
    expect(h.attempts).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(h.plan().reviewGroups()).toHaveLength(2);
  });
  it("binds grants to exact steps, keeps a stop and enforces denial even with approval", async () => {
    const h = fixture();
    const p = h.plan();
    const specs = ["a", "b", "c", "d"].map((id) => step(id, "file"));
    const approval = { actor: "user:test", authorize: () => "ask" as const };
    const approved = new Set(p.save(specs).map((r) => r.digest));
    expect((await p.run(approval)).every((r) => r.status === "review")).toBe(true);
    p.save(specs.map((s) => (s.id === "b" ? { ...s, target: "changed" } : s)));
    p.stop("c");
    await p.run({ ...approval, approved, authorize: (s) => (s.id === "d" ? "refuse" : "ask") });
    expect(h.attempts).toEqual(["a"]);
    expect(p.list().map((r) => r.status)).toEqual(["verified", "review", "stopped", "blocked"]);
  });
  it("matches external deliveries on content, account and destination without granting consent", async () => {
    const h = fixture();
    const p = h.plan();
    const specs = ["a", "b", "c", "d"].map((id) => step(id, "mail"));
    p.save(specs);
    for (const s of specs)
      h.remote.set(s.id, {
        ...s,
        ...(s.id === "a"
          ? { account: "other" }
          : s.id === "b"
            ? { target: "other" }
            : s.id === "c"
              ? { payloadHash: "different" }
              : {}),
      });
    const result = await p.run({ ...allowed, reconcileOnly: true });
    expect(result.map((r) => r.status)).toEqual(["pending", "pending", "pending", "verified"]);
    expect(h.attempts).toEqual([]);
  });
});
