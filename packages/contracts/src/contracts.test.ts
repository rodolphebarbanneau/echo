import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  ECHO_RPC_METHODS,
  ECHO_RPC_REQUIRED_SCOPES,
  SafeHttpUrl,
  WidgetManifest,
  capabilitiesRequireApproval,
  effectClassOf,
} from "./index.ts";

describe("@echo/contracts schemas & policy helpers", () => {
  it("maps every ECHO_RPC_METHOD to a required T3 scope", () => {
    for (const method of Object.values(ECHO_RPC_METHODS)) {
      expect(ECHO_RPC_REQUIRED_SCOPES[method]).toBeDefined();
    }
  });

  it("classifies all 6 effect kinds strictly into steer | publish | land (I6)", () => {
    expect(effectClassOf("launch_thread")).toBe("steer");
    expect(effectClassOf("send_message")).toBe("steer");
    expect(effectClassOf("answer_request")).toBe("steer");
    expect(effectClassOf("publish_branch")).toBe("publish");
    expect(effectClassOf("open_pr")).toBe("publish");
    expect(effectClassOf("merge_pr")).toBe("land");
  });

  it("rejects javascript: and data: URLs in SafeHttpUrl", () => {
    const decode = Schema.decodeUnknownSync(SafeHttpUrl);
    expect(decode("https://example.com/status")).toBe("https://example.com/status");
    expect(() => decode("javascript:alert(1)")).toThrow();
    expect(() => decode("data:text/html,<script>1</script>")).toThrow();
  });

  it("detects privileged capabilities requiring settings.write or terminal.operate", () => {
    expect(capabilitiesRequireApproval({ echoRead: true })).toEqual({
      needsSettingsWrite: false,
      needsTerminalOperate: false,
      bindsCodeDigest: false,
    });
    expect(
      capabilitiesRequireApproval({
        http: ["https://api.example.com" as SafeHttpUrl],
      }),
    ).toEqual({
      needsSettingsWrite: true,
      needsTerminalOperate: false,
      bindsCodeDigest: true,
    });

    const manifest = Schema.decodeSync(WidgetManifest)({
      schemaVersion: 1,
      id: "build-health",
      title: "Build Health",
      icon: "activity",
      sizes: ["s", "l"],
      defaultSize: "l",
      refreshSeconds: 60,
      capabilities: { echoRead: true },
    });
    expect(manifest.id).toBe("build-health");
  });
});
