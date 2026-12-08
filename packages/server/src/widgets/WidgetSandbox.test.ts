import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { WidgetManifest, WidgetSlug } from "@echo/contracts";
import { createWidgetZipBase64, parseWidgetZipBase64 } from "./WidgetBundle.ts";
import { WidgetRepository } from "./WidgetRepository.ts";
import {
  SubprocessWidgetSandbox,
  assertAllowedHttpUrl,
  isPrivateOrLoopbackIp,
} from "./WidgetSandbox.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const BASE_MANIFEST: WidgetManifest = {
  schemaVersion: 1,
  id: "demo-status" as WidgetSlug,
  title: "Demo Status",
  icon: "activity",
  sizes: ["s", "l"],
  defaultSize: "l",
  refreshSeconds: 60,
  capabilities: { echoRead: true },
};

const BRIDGE = {
  readEchoState: async () => ({ openActions: 3, goals: 2 }),
  readT3State: async () => ({ threads: [] }),
};

describe("WidgetSandbox security & isolation (Spec 8.2, 8.4)", () => {
  it("executes a valid widget in an isolated subprocess and renders declarative UI tree", async () => {
    const sandbox = new SubprocessWidgetSandbox();
    const res = await sandbox.run({
      slug: "demo-status",
      manifest: BASE_MANIFEST,
      approvedCapabilities: { echoRead: true },
      size: "l",
      config: {},
      bridge: BRIDGE,
      files: {
        "widget.json": JSON.stringify(BASE_MANIFEST),
        "widget.js": `
          import { defineWidget, ui } from "@echo/widget-sdk";
          export default defineWidget({
            async read(ctx) {
              const state = await ctx.echo.getState();
              return { count: state.openActions };
            },
            render(data) {
              return ui.stat(String(data.count), "Open Actions", { tone: "ok" });
            },
          });
        `,
      },
    });
    expect(res.data).toEqual({ count: 3 });
    expect(res.tree).toEqual({
      type: "stat",
      value: "3",
      label: "Open Actions",
      tone: "ok",
    });
  });

  it("blocks ambient Node globals (process, require, fs) and arbitrary imports", async () => {
    const sandbox = new SubprocessWidgetSandbox();

    await expect(
      sandbox.run({
        slug: "escape-process",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "widget.js": `
            export default defineWidget({
              async read() { return { env: process.env }; },
              render() { return ui.empty("x"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/process is not defined/);

    await expect(
      sandbox.run({
        slug: "escape-import",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "s",
        config: {},
        bridge: BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "widget.js": `
            import fs from "node:fs";
            export default defineWidget({
              async read() { return fs.readFileSync("/etc/passwd", "utf8"); },
              render() { return ui.empty("x"); },
            });
          `,
        },
      }),
    ).rejects.toThrow(/only import from '@echo\/widget-sdk'/);
  });

  it("blocks SSRF private/loopback/metadata IP ranges and undeclared HTTP origins", async () => {
    expect(isPrivateOrLoopbackIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrLoopbackIp("192.168.1.10")).toBe(true);
    expect(isPrivateOrLoopbackIp("::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("93.184.216.34")).toBe(false);

    await expect(
      assertAllowedHttpUrl("http://127.0.0.1:3773/api", ["http://127.0.0.1:3773"]),
    ).rejects.toThrow(/SSRF/);
    await expect(
      assertAllowedHttpUrl("http://169.254.169.254/latest/meta-data", [
        "http://169.254.169.254",
      ]),
    ).rejects.toThrow(/SSRF/);
    await expect(
      assertAllowedHttpUrl("https://evil.example/data", ["https://api.github.com"]),
    ).rejects.toThrow(/not declared/);
  });

  it("rejects UI trees exceeding the 2,000-node limit", async () => {
    const sandbox = new SubprocessWidgetSandbox();
    await expect(
      sandbox.run({
        slug: "giant-tree",
        manifest: BASE_MANIFEST,
        approvedCapabilities: {},
        size: "l",
        config: {},
        bridge: BRIDGE,
        files: {
          "widget.json": JSON.stringify(BASE_MANIFEST),
          "widget.js": `
            export default defineWidget({
              async read() { return {}; },
              render() {
                const kids = [];
                for (let i = 0; i < 2100; i++) kids.push(ui.badge("n" + i));
                return ui.stack(kids);
              },
            });
          `,
        },
      }),
    ).rejects.toThrow(/2000-node limit|131072-byte limit/);
  });

  it("persists widget commits in git repository, restores history, and round-trips .echo-widget.zip safely", () => {
    const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-wrepo-"));
    cleanups.push(() => Fs.rmSync(tmpDir, { recursive: true, force: true }));

    const repo = new WidgetRepository(tmpDir);
    const slug = "demo-status" as WidgetSlug;
    const v1 = repo.saveFiles(
      slug,
      {
        "widget.json": JSON.stringify(BASE_MANIFEST, null, 2),
        "widget.tsx": "export default defineWidget({ read: async () => 1, render: () => ui.empty('v1') });",
      },
      "Initial v1",
    );
    repo.saveFiles(
      slug,
      {
        "widget.json": JSON.stringify(BASE_MANIFEST, null, 2),
        "widget.tsx": "export default defineWidget({ read: async () => 2, render: () => ui.empty('v2') });",
      },
      "Update v2",
    );

    const history = repo.listHistory(slug);
    expect(history.length).toBeGreaterThanOrEqual(2);

    const restored = repo.restore(slug, v1.commitSha);
    expect(restored.files["widget.tsx"]).toContain("v1");

    const zipB64 = createWidgetZipBase64(restored.files);
    const parsed = parseWidgetZipBase64(zipB64);
    expect(parsed.slug).toBe(slug);
    expect(parsed.files["widget.tsx"]).toContain("v1");

    // Path traversal zip rejected
    expect(() =>
      createWidgetZipBase64({
        "../evil.txt": "nope",
      }),
    ).toThrow(/unsafe bundle path/i);
  });
});
