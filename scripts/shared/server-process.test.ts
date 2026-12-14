import assert from "node:assert/strict";
import { test } from "node:test";
import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { observeMaster } from "./server-process.ts";

test("startup reads complete pairing links, isolates streams and redacts bounded logs", async () => {
  const child = Object.assign(new ChildProcess(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const master = observeMaster(child);
  child.stdout.write("http://127.0.0.1/pair#token=first_part");
  child.stderr.write("a".repeat(9000) + "\n");
  child.stderr.write("database ready\n");
  child.stdout.end("_second_part\n");
  child.stderr.end("token=private\n");
  assert.equal(await master.waitForPairing(), "first_part_second_part");
  assert.ok(master.logTail().length <= 8000);
  assert.match(master.logTail(), /database ready/);
  assert.doesNotMatch(master.logTail(), /first_part|second_part|private/);
  assert.match(master.logTail(), /token=\[redacted\]/);
});
