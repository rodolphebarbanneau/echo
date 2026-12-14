import assert from "node:assert/strict";
import * as Path from "node:path";
import { test } from "node:test";
import type { Page } from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { CAPTURES } from "./catalog.ts";
import { assertSafeText } from "./checks.ts";
import { parseCaptureArgs } from "./cli.ts";
import { SCREENSHOTS_DIR } from "./images.ts";
import { checkedScreenshot, manifestRoute, saveDiagnostic } from "./output.ts";
import { assertGuideCopy } from "./workspace-guides.ts";

test("capture selection validates the whole request and keeps catalog order", () => {
  const full = parseCaptureArgs([]);
  assert.equal(full.out, SCREENSHOTS_DIR);
  assert.equal(full.partial, false);
  assert.equal(full.selected.length, 19);
  assert.equal(new Set(full.selected.map(({ name }) => name)).size, full.selected.length);
  const subset = parseCaptureArgs([
    "--only",
    "mobile, orbit, mobile",
    "--home",
    "previous",
    "--keep",
  ]);
  assert.deepEqual(
    subset.selected.map(({ name }) => name),
    ["orbit", "mobile"],
  );
  assert.equal(subset.partial, true);
  assert.equal(subset.home, Path.resolve("previous"));
  assert.equal(subset.keep, true);
  assert.throws(() => parseCaptureArgs(["--only", "orbit,typo"]), /Unknown capture typo/u);
  assert.throws(() => parseCaptureArgs(["--only", ", "]), /at least one/u);
  assert.throws(() => parseCaptureArgs(["--out", "--keep"]));
  assert.throws(() => parseCaptureArgs(["--png", ""]));
});

test("manifest routes omit credentials, fragments and generated identifiers", () => {
  const id = "32c4a0f1-5b58-4396-8ca6-9240fa36683c";
  const route = (path: string) => manifestRoute(new URL(path, "http://127.0.0.1:7777"));
  assert.equal(
    route(`/echo/spaces/space_${id}/goals/goal_${id}`),
    "/echo/spaces/:space/goals/:goal",
  );
  assert.equal(
    route(`/settings/spaces?spaceId=space_${id}&token=secret`),
    "/settings/spaces?spaceId=:space",
  );
  assert.equal(
    route(`/settings/workspaces?workspaceId=${id}#token=secret`),
    "/settings/workspaces?workspaceId=:workspace",
  );
  assert.equal(route("/echo?other=secret#token=secret"), "/echo");
});

test("only sharing can show loopback, and private text never appears in errors", () => {
  const home = "/capture/synthetic";
  const sharing = CAPTURES.find(({ name }) => name === "sharing")!;
  assert.deepEqual(
    CAPTURES.filter((capture) => capture.loopback),
    [sharing],
  );
  assertSafeText("127.0.0.1:9876", sharing, home);
  assert.throws(() => assertSafeText("127.0.0.1", { name: "other" }, home));
  for (const value of [
    "192.168.10.2",
    "172.20.2.1",
    "fd00::1",
    "/home/private",
    "/pair#secret",
    "token=abc",
    home,
  ]) {
    assert.throws(
      () => assertSafeText(value, sharing, home),
      (error: Error) => !error.message.includes(value),
    );
  }
});

test("a QR code appearing during a screenshot blocks both publication and PNG diagnostics", async () => {
  const capture = CAPTURES[0]!;
  let taken = false;
  const page = {
    evaluate: async () => ({ text: capture.shows.join(" "), rendered: "", qr: Number(taken) }),
    screenshot: async () => {
      taken = true;
      return Buffer.alloc(0);
    },
  } as unknown as Page;
  await assert.rejects(checkedScreenshot(page, capture, "/capture"), /pairing QR code/u);
  assert(taken);
  taken = false;
  await assert.rejects(saveDiagnostic(page, capture, "/capture", "\0"), /pairing QR code/u);
  assert(taken);
});

test("guide crops require reviewed UI text and refuse unexpected content without echoing it", () => {
  const text = "Northlight Playground Create workspace Connect to workspace Manage workspaces";
  const check = (copy: string, unsafe = false) => assertGuideCopy("workspace-switch", copy, unsafe);
  check(text);
  assert.throws(() => check("Northlight"), /missing expected/u);
  assert.throws(() => check(text, true), /private or unexpected/u);
  assert.throws(() => check(text + " unrelated"), /contains unreviewed text$/u);
  assert.throws(() => check(text + " hidden@example.test"), /private or unexpected content$/u);
});
