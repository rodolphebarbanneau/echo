import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@echo/contracts";
import { checkWidgetFiles, checkWidgetFilesStatic, validateWidgetTree } from "./checker.ts";
import { nav } from "./nav.ts";
import { ui } from "./ui.ts";

const SPEC_MANIFEST = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    schemaVersion: 1,
    id: "open-prs",
    title: "Open Pull Requests",
    icon: "git-pull-request",
    sizes: ["s", "l", "xl"],
    defaultSize: "l",
    refreshSeconds: 60,
    capabilities: { t3Read: true },
    ...overrides,
  });

describe("@echo/widget-sdk checker & helpers", () => {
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
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.sizesChecked).toEqual(["s", "l"]);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it("strips real TypeScript types, bundles local ./helper.ts, and dry-runs s/l/xl", () => {
    const res = checkWidgetFilesStatic({
      "widget.json": SPEC_MANIFEST(),
      "helper.ts": `
        export interface PrLabelInput {
          readonly repo: string;
          readonly num: number;
        }
        export function formatPrRef(input: PrLabelInput): string {
          return \`\${input.repo} #\${input.num}\`;
        }
      `,
      "index.ts": `
        import { defineWidget, ui, nav } from "@echo/widget-sdk";
        import type { WidgetContext, WidgetPullRequestSummary, WidgetRenderOptions } from "@echo/widget-sdk";
        import { formatPrRef } from "./helper";

        interface Data {
          readonly prs: ReadonlyArray<WidgetPullRequestSummary>;
        }

        const LIMITS = { s: 3, l: 8, xl: 15 } as const;

        export default defineWidget<Data>({
          async read(ctx: WidgetContext): Promise<Data> {
            return { prs: (await ctx.t3?.pullRequests({ state: "open" })) ?? [] };
          },
          render({ prs }: Data, { size }: WidgetRenderOptions) {
            if (prs.length === 0) return ui.empty("No open pull requests.");
            return ui.list(
              prs.slice(0, LIMITS[size]).map((pr) => ({
                title: pr.title,
                subtitle: formatPrRef({ repo: pr.repository, num: pr.number }),
                onPress: nav.openUrl(pr.url),
              })),
            );
          },
        });
      `,
    });
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.sizesChecked).toEqual(["s", "l", "xl"]);
  });

  it("catches invalid UI trees and size-specific render bugs during dry-run", () => {
    const badNode = checkWidgetFilesStatic({
      "widget.json": SPEC_MANIFEST(),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        export default defineWidget({
          async read() { return {}; },
          render(_data, { size }) {
            if (size === "xl") {
              return { type: "totally_bogus_block", text: "nope" } as never;
            }
            return ui.empty("ok");
          },
        });
      `,
    });
    expect(badNode.ok).toBe(false);
    expect(badNode.sizesChecked).toEqual(["s", "l"]);
    expect(
      badNode.errors.some((e) => e.includes('Size "xl"') && e.includes("Invalid widget UI tree")),
    ).toBe(true);

    const badUrl = checkWidgetFilesStatic({
      "widget.json": SPEC_MANIFEST(),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        export default defineWidget({
          async read() { return {}; },
          render() {
            return ui.button("Bad", { kind: "open_url", url: "javascript:alert(1)" } as never);
          },
        });
      `,
    });
    expect(badUrl.ok).toBe(false);
    expect(badUrl.errors.some((e) => e.includes("Invalid widget UI tree"))).toBe(true);
  });

  it("rejects ambient node imports, path traversal imports, eval/require, and file traversal", () => {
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

    const traversalImport = checkWidgetFilesStatic({
      "widget.json": SPEC_MANIFEST(),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        import { secret } from "../other-widget/secret";
        export default defineWidget({
          async read() { return { secret }; },
          render: () => ui.empty("x"),
        });
      `,
    });
    expect(traversalImport.ok).toBe(false);
    expect(traversalImport.errors.some((e) => e.includes(".."))).toBe(true);
  });

  it("supports async checkWidgetFiles that executes read() against empty mock ctx", async () => {
    const res = await checkWidgetFiles({
      "widget.json": SPEC_MANIFEST({ capabilities: { echoRead: true } }),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        interface CustomShape {
          readonly customEntries: ReadonlyArray<string>;
        }
        export default defineWidget<CustomShape>({
          async read(ctx) {
            const spaces = (await ctx.echo?.spaces()) ?? [];
            return { customEntries: spaces.map((p) => p.name) };
          },
          render({ customEntries }, { size }) {
            if (customEntries.length === 0) return ui.empty("Empty " + size);
            return ui.stat(String(customEntries.length), "Entries");
          },
        });
      `,
    });
    expect(res.ok).toBe(true);
    expect(res.sizesChecked).toEqual(["s", "l", "xl"]);
  });

  it("reads each size independently and passes null through to render", async () => {
    const result = await checkWidgetFiles({
      "widget.json": SPEC_MANIFEST(),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        export default defineWidget({
          async read({ size }) {
            if (size === "xl") throw new Error("xl read failed");
            return size === "s" ? null : size;
          },
          render(data, { size }) {
            if (data !== (size === "s" ? null : size)) throw new Error("wrong data");
            return ui.empty("Ready");
          },
        });
      `,
    });
    expect(result.ok).toBe(false);
    expect(result.sizesChecked).toEqual(["s", "l"]);
    expect(result.errors).toEqual(['Size "xl": Widget read() failed: xl read failed']);
  });

  it("applies the live read data budget before rendering, measured in UTF-8 bytes", async () => {
    const result = await checkWidgetFiles({
      "widget.json": SPEC_MANIFEST({ sizes: ["l"] }),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        export default defineWidget({
          async read() { return "界".repeat(90_000); },
          render() { return ui.empty("Ready"); },
        });
      `,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("read() data exceeds");
    expect(result.sizesChecked).toEqual([]);
  });

  it("validates UI trees built with sdk ui/nav helpers including both openThread forms", () => {
    const envId = "env_master" as EnvironmentId;
    const threadId = "thr_123" as ThreadId;
    expect(nav.openThread({ environmentId: envId, threadId })).toEqual({
      kind: "open_thread",
      threadRef: { environmentId: envId, threadId },
    });
    expect(nav.openThread(envId, threadId)).toEqual({
      kind: "open_thread",
      threadRef: { environmentId: envId, threadId },
    });

    const tree = ui.stack([
      ui.row([ui.stat("4", "Active Goals", { tone: "ok" }), ui.badge("Live", "run")], "sm"),
      ui.progress("Ship v1", 75, "3/4"),
      ui.button("Open thread", nav.openThread({ environmentId: envId, threadId }), "outline"),
    ]);
    expect(validateWidgetTree(tree)).toEqual([]);
  });

  it("blocks outer-realm VM escape attempts and enforces read() timeout guard in dry-run check", async () => {
    const protoEscape = checkWidgetFilesStatic({
      "widget.json": SPEC_MANIFEST({ sizes: ["s"], defaultSize: "s" }),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        export default defineWidget({
          async read() { return {}; },
          render() {
            const p = (ui.stat as any).constructor("return process")();
            return ui.stat(String(p?.version ?? ""), "Escaped");
          },
        });
      `,
    });
    expect(protoEscape.ok).toBe(false);
    expect(protoEscape.errors.some((e) => /Code generation from strings disallowed/i.test(e))).toBe(
      true,
    );

    const thenableEscape = await checkWidgetFiles({
      "widget.json": SPEC_MANIFEST({ sizes: ["s"], defaultSize: "s" }),
      "index.ts": `
        import { defineWidget, ui } from "@echo/widget-sdk";
        export default defineWidget({
          read() {
            return {
              then(resolve: any) {
                const p = resolve.constructor("return process")();
                resolve({ version: p?.version ?? "none" });
              },
            };
          },
          render() {
            return ui.empty("ok");
          },
        });
      `,
    });
    expect(thenableEscape.ok).toBe(false);
    expect(
      thenableEscape.errors.some((e) => /Code generation from strings disallowed/i.test(e)),
    ).toBe(true);

    const hangingRead = await checkWidgetFiles(
      {
        "widget.json": SPEC_MANIFEST({ sizes: ["s"], defaultSize: "s" }),
        "index.ts": `
          import { defineWidget, ui } from "@echo/widget-sdk";
          export default defineWidget({
            read() {
              return new Promise(() => {});
            },
            render() {
              return ui.empty("ok");
            },
          });
        `,
      },
      { readTimeoutMs: 60 },
    );
    expect(hangingRead.ok).toBe(false);
    expect(hangingRead.errors.some((e) => /timeout/i.test(e))).toBe(true);
  });
});
