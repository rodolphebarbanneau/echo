import { describe, expect, it } from "vite-plus/test";
import { checkWidgetFilesStatic, validateWidgetTree } from "./checker.ts";
import { ui } from "./ui.ts";

describe("@echo/widget-sdk static checker", () => {
  it("accepts a clean widget bundle and warns on privileged capabilities", () => {
    const res = checkWidgetFilesStatic({
      "widget.json": JSON.stringify({
        schemaVersion: 1,
        id: "deploy-health",
        title: "Deploy Health",
        icon: "activity",
        sizes: ["s", "l"],
        defaultSize: "l",
        refreshSeconds: 60,
        capabilities: {
          echoRead: true,
          http: ["https://status.example.com"],
        },
      }),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        export default defineWidget({
          read: async () => ({ ok: true }),
          render: () => ui.stat("99.9%", "Uptime"),
        });
      `,
    });
    expect(res.ok).toBe(true);
    expect(res.sizesChecked).toEqual(["s", "l"]);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it("rejects ambient node imports, eval/require, and path traversal", () => {
    const res = checkWidgetFilesStatic({
      "../escape.txt": "bad",
      "widget.json": JSON.stringify({
        schemaVersion: 1,
        id: "bad-widget",
        title: "Bad",
        icon: "x",
        sizes: ["s"],
        defaultSize: "s",
        refreshSeconds: 60,
        capabilities: {},
      }),
      "index.ts": `
        import fs from "node:fs";
        const x = require("child_process");
        export default { fs, x };
      `,
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("Disallowed file path"))).toBe(true);
    expect(res.errors.some((e) => e.includes("dynamic code primitive"))).toBe(true);
    expect(res.errors.some((e) => e.includes("ambient Node/OS imports"))).toBe(true);
  });

  it("validates UI trees built with sdk ui helpers", () => {
    const tree = ui.stack([
      ui.stat("4", "Active Goals", { tone: "ok" }),
      ui.progress("Ship v1", 75, "3/4"),
    ]);
    expect(validateWidgetTree(tree)).toEqual([]);
  });
});
