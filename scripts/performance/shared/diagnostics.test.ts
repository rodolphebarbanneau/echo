import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeConsoleText, sanitizeDiagnosticUrl } from "./diagnostics.ts";

test("performance reports preserve the failing route without local paths or pairing data", () => {
  const request = "http://user:pass@127.0.0.1:34091/api/echo/rpc?token=secret#session";
  assert.equal(sanitizeDiagnosticUrl(request), "http://127.0.0.1:<port>/api/echo/rpc");
  assert.equal(
    sanitizeConsoleText("Error at " + request + " (file:///var/tmp/echo/home)"),
    "Error at http://127.0.0.1:<port>/api/echo/rpc (file://<redacted>)",
  );
  assert.equal(
    sanitizeConsoleText("Invalid data:text/plain;base64,c2VjcmV0 blob:http://localhost:5040/id"),
    "Invalid data:<redacted> blob:<redacted>",
  );
  assert.equal(
    sanitizeDiagnosticUrl("echo://app/12345678-1234-1234-1234-123456789012/123456789abcdef0"),
    "echo://app/:uuid/:redacted",
  );
});
