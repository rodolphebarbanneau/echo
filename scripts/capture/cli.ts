/**
 * Captures the product screenshots used by the site.
 *
 *   npm run capture -- [options]
 *
 * Each run prepares a disposable home, plays the Loftline 2.4 release story in the
 * offline fixture, opens the real application in a real browser, and walks to each
 * view through its routes and controls. Nothing is drawn or edited afterwards. A
 * capture is written only after its view has settled and passed the checks in checks.ts.
 *
 * Options
 *   --out <dir>      Where the WebP files and manifest.json go. Default site/public/screenshots.
 *   --only a,b       Capture only these names. The manifest keeps its other entries.
 *   --home <dir>     Reuse a home from an earlier run instead of seeding a new one.
 *   --keep           Keep the home afterwards and print its path.
 *   --png <dir>      Also write the lossless PNG of every capture to this directory.
 *   --rehearse       Exercise a paused scheduled task after the screenshots.
 *   --list           Print the capture names and stop.
 */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "../shared/paths.ts";
import { CAPTURES } from "./catalog.ts";
import { settle } from "./checks.ts";
import { SCREENSHOTS_DIR } from "./images.ts";
import { checkedScreenshot, prepareOutput, saveDiagnostic } from "./output.ts";
import { withStorySession } from "./session.ts";

export function parseCaptureArgs(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      only: { type: "string" },
      home: { type: "string" },
      keep: { type: "boolean", default: false },
      png: { type: "string" },
      list: { type: "boolean", default: false },
      rehearse: { type: "boolean", default: false },
    },
  });
  const directory = (flag: "out" | "home" | "png") => {
    const value = values[flag];
    if (value === undefined) return null;
    if (!value.trim()) throw new Error("--" + flag + " needs a directory.");
    return Path.resolve(value);
  };
  const only = values.only
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (only?.length === 0) throw new Error("--only needs at least one capture name.");
  for (const name of only ?? []) {
    if (!CAPTURES.some((capture) => capture.name === name))
      throw new Error("Unknown capture " + name + ".");
  }
  return {
    out: directory("out") ?? SCREENSHOTS_DIR,
    home: directory("home"),
    png: directory("png"),
    keep: values.keep,
    list: values.list,
    rehearse: values.rehearse,
    partial: only !== undefined,
    selected: CAPTURES.filter((capture) => !only || only.includes(capture.name)),
  };
}

async function main() {
  const options = parseCaptureArgs(process.argv.slice(2));
  if (options.list) {
    for (const capture of CAPTURES) console.log(capture.name.padEnd(14) + capture.caption);
    return;
  }
  const output = prepareOutput(options.out, options.png, options.partial);
  const home = options.home ?? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-capture-"));
  const failures: string[] = [];
  try {
    await withStorySession(home, async (session) => {
      for (const capture of options.selected) {
        const page = await session.pageFor(capture.device ?? "desktop");
        session.errors.length = 0;
        try {
          await capture.open(page, session.ids);
          await settle(page);
          const screenshot = await checkedScreenshot(page, capture, home);
          assert.deepEqual(session.errors, [], capture.name + " raised a page error.");
          await output.save(capture, new URL(page.url()), screenshot);
        } catch (error) {
          const message =
            error instanceof Error ? error.message.split("\n", 4).join(" ") : String(error);
          failures.push(capture.name + ": " + message);
          console.error("[capture] " + capture.name + " failed. " + message);
          if (options.png) {
            await saveDiagnostic(page, capture, home, options.png).catch(() => undefined);
          }
        }
      }
      output.writeManifest(session.start, session.browserVersion);
      if (options.rehearse) {
        const { verifyScheduledTask } = await import("../demo/schedule.ts");
        await verifyScheduledTask(session.desktop);
      }
    });
  } finally {
    if (options.home || options.keep) console.log("[capture] Home kept at " + home);
    else Fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
  if (failures.length) {
    throw new Error(failures.length + " capture(s) failed:\n  " + failures.join("\n  "));
  }
  console.log(
    `[capture] Wrote ${options.selected.length} capture(s) and manifest.json to ${Path.relative(REPO_ROOT, options.out)}`,
  );
}

if (import.meta.main) await main();
