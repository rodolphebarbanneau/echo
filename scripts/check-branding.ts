import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const WEB_DIR = Path.join(REPO_ROOT, ".build", "t3code", "apps", "web");

const CHECKS: ReadonlyArray<{
  readonly file: string;
  readonly mustContain: ReadonlyArray<string>;
  readonly mustNotContain: ReadonlyArray<string>;
}> = [
  {
    file: "index.html",
    mustContain: ["<title>Echo</title>", "echo-tab-icon.svg", "echo-app-icon.svg"],
    mustNotContain: ["<title>T3 Code</title>", 'alt="T3 Code"', "T3 Code splash screen"],
  },
  {
    file: "public/manifest.webmanifest",
    mustContain: ['"name": "Echo"', '"short_name": "Echo"'],
    mustNotContain: ['"name": "T3 Code"', '"short_name": "T3 Code"'],
  },
  {
    file: "src/branding.ts",
    mustContain: ['?? "Echo"', "ECHO_TRADEMARK_NOTICE", "unofficial open-source project"],
    mustNotContain: ['?? "T3 Code"', "https://t3.codes/download"],
  },
  {
    file: "src/components/T3Wordmark.tsx",
    mustContain: ['aria-label="Echo"', 'viewBox="17 17 86 86"'],
    mustNotContain: ['viewBox="15.5309 37 94.3941 56.96"'],
  },
  {
    file: "src/components/T3AppIcon.tsx",
    mustContain: ["/echo-app-icon.svg"],
    mustNotContain: ["t3-black-web-apple-touch-180.png"],
  },
  {
    file: "src/components/ui/standalone-page.tsx",
    mustContain: ['aria-label="Echo"', ">Echo<"],
    mustNotContain: ['aria-label="T3 Code"', ">Code<"],
  },
  {
    file: "src/components/sidebar/SidebarChrome.tsx",
    mustContain: ["Echo home", '{"Echo"}'],
    mustNotContain: ["T3 Code home", '{"Code"}'],
  },
];

function main(): void {
  const failures: Array<string> = [];
  for (const check of CHECKS) {
    const fullPath = Path.join(WEB_DIR, check.file);
    if (!Fs.existsSync(fullPath)) {
      failures.push(`Missing file: ${check.file}`);
      continue;
    }
    const content = Fs.readFileSync(fullPath, "utf8");
    for (const expected of check.mustContain) {
      if (!content.includes(expected)) {
        failures.push(`${check.file} is missing expected Echo branding: ${expected}`);
      }
    }
    for (const forbidden of check.mustNotContain) {
      if (content.includes(forbidden)) {
        failures.push(`${check.file} still contains upstream T3 Code branding: ${forbidden}`);
      }
    }
  }
  if (failures.length > 0) {
    console.error("[check-branding] FAILED (Gate G12):");
    for (const failure of failures) console.error(`  - ${failure}`);
    Process.exit(1);
  }
  console.log("[check-branding] PASSED (Gate G12): All Echo branding replacements verified.");
}

main();
