import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { test } from "node:test";
import {
  contractChanges,
  inspectOverlay,
  nativeTree,
  PATCH_LIMITS,
  type Inventory,
  type OverlayManifest,
} from "../overlay/inventory.ts";
import { applyCopies, generatedPackage } from "../overlay/sources.ts";
import { UPSTREAM_DIR } from "../overlay/worktree.ts";
import { REPO_ROOT } from "../shared/paths.ts";
import { BRANDING_CHECKED_FILES, verifyBranding } from "./branding.ts";

const MANIFEST_PATH = Path.join(REPO_ROOT, "overlay", "manifest.json");
const NATIVE_CONTRACT_PATH = Path.join(REPO_ROOT, "overlay", "native-files.json");

function loadManifest(): OverlayManifest {
  return JSON.parse(Fs.readFileSync(MANIFEST_PATH, "utf8")) as OverlayManifest;
}

function collectPatchTargetFiles(manifest: OverlayManifest): Array<string> {
  const files = new Set<string>();
  for (const relPatch of manifest.patches) {
    const patchText = Fs.readFileSync(Path.join(REPO_ROOT, relPatch), "utf8");
    for (const line of patchText.split(/\r?\n/u)) {
      const match = line.match(/^(?:---|\+\+\+) [ab]\/(.+)$/u);
      if (match?.[1] && match[1] !== "/dev/null") {
        files.add(match[1]);
      }
    }
  }
  return [...files];
}

function materializeUpstreamFiles(
  targetDir: string,
  commit: string,
  relFiles: ReadonlyArray<string>,
): void {
  const unique = [...new Set(relFiles)].sort();
  const request = unique.map((file) => `${commit}:${file}`).join("\n") + "\n";
  const output = execFileSync("git", ["-C", UPSTREAM_DIR, "cat-file", "--batch"], {
    input: request,
    maxBuffer: 64 * 1024 * 1024,
  });

  let offset = 0;
  for (const file of unique) {
    const newline = output.indexOf(0x0a, offset);
    assert.notEqual(newline, -1, `Unexpected EOF reading upstream blob header for ${file}`);
    const header = output.subarray(offset, newline).toString("utf8");
    offset = newline + 1;
    if (header.endsWith(" missing")) continue;
    const parts = header.split(" ");
    const size = Number(parts[2]);
    assert.ok(
      Number.isInteger(size) && size >= 0,
      `Invalid git blob header for ${file}: ${header}`,
    );
    const body = output.subarray(offset, offset + size);
    offset += size + 1; // Trailing LF after object content.
    const dest = Path.join(targetDir, file);
    Fs.mkdirSync(Path.dirname(dest), { recursive: true });
    Fs.writeFileSync(dest, body);
  }
}

function materializeBrandedTree(targetDir: string, manifest: OverlayManifest): void {
  const neededFiles = [...BRANDING_CHECKED_FILES, ...collectPatchTargetFiles(manifest)];
  materializeUpstreamFiles(targetDir, manifest.upstreamCommit, neededFiles);

  const nonPackageCopies: OverlayManifest = {
    ...manifest,
    copies: manifest.copies.filter((entry) => !entry.from.startsWith("packages/")),
  };
  applyCopies(targetDir, nonPackageCopies);

  const desktopPkgPath = Path.join(targetDir, "apps", "desktop", "package.json");
  Fs.mkdirSync(Path.dirname(desktopPkgPath), { recursive: true });
  Fs.writeFileSync(desktopPkgPath, generatedPackage(manifest, "apps/desktop/package.json"));

  for (const relPatch of manifest.patches) {
    const patchText = Fs.readFileSync(Path.join(REPO_ROOT, relPatch), "utf8").replace(
      /\r\n/gu,
      "\n",
    );
    execFileSync("git", ["apply", "--whitespace=nowarn", "-"], {
      cwd: targetDir,
      input: patchText,
      stdio: "pipe",
    });
  }
}

test("Echo product notifications, links, and branding checks stay aligned with overlay protections", async (t) => {
  const manifest = loadManifest();
  const tempDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-branding-test-"));
  t.after(() => Fs.rmSync(tempDir, { recursive: true, force: true }));

  await t.test("overlay patches respect budget and native-files contract", () => {
    const inventory = inspectOverlay(
      REPO_ROOT,
      manifest,
      nativeTree(UPSTREAM_DIR, manifest.upstreamCommit),
    );
    assert.ok(
      inventory.counts.patches <= PATCH_LIMITS.files,
      `Expected <= ${PATCH_LIMITS.files} patches, got ${inventory.counts.patches}`,
    );
    const totalChanged = inventory.counts.added + inventory.counts.removed;
    assert.ok(
      totalChanged <= PATCH_LIMITS.changedLines,
      `Expected <= ${PATCH_LIMITS.changedLines} changed lines, got ${totalChanged}`,
    );

    const expected: Inventory["contract"] = JSON.parse(
      Fs.readFileSync(NATIVE_CONTRACT_PATH, "utf8"),
    );
    assert.deepEqual(contractChanges(expected, inventory.contract), []);
  });

  materializeBrandedTree(tempDir, manifest);

  await t.test("verifyBranding passes on the freshly overlaid Echo tree", () => {
    assert.deepEqual(verifyBranding({ buildDir: tempDir }), []);
  });

  await t.test(
    "GitHub star prompt targets rodolphebarbanneau/echo while keeping dismissal storage compatible",
    () => {
      const starPrompt = Fs.readFileSync(
        Path.join(tempDir, "apps/web/src/components/GitHubStarPrompt.tsx"),
        "utf8",
      );
      assert.match(starPrompt, /const REPOSITORY = "rodolphebarbanneau\/echo";/u);
      assert.ok(!starPrompt.includes("pingdotgg/t3code"));
      assert.ok(starPrompt.includes("repository: REPOSITORY,"));
      assert.ok(starPrompt.includes("https://github.com/${REPOSITORY}"));
      assert.ok(starPrompt.includes('const SENT_KEY = "t3code:github-star-prompt:sent";'));
      assert.ok(
        starPrompt.includes('const DISMISSED_KEY = "t3code:github-star-prompt:dismissed";'),
      );
      assert.ok(starPrompt.includes("githubStarPromptDismissed"));
    },
  );

  await t.test(
    "verifyBranding catches branding, attribution, and compatibility regressions",
    () => {
      const cases: ReadonlyArray<{
        readonly label: string;
        readonly file: string;
        readonly from: string;
        readonly to: string;
        readonly expectedFailure: RegExp;
      }> = [
        {
          label: "star prompt repository",
          file: "apps/web/src/components/GitHubStarPrompt.tsx",
          from: 'const REPOSITORY = "rodolphebarbanneau/echo";',
          to: 'const REPOSITORY = "pingdotgg/t3code";',
          expectedFailure: /GitHubStarPrompt\.tsx.*pingdotgg\/t3code/u,
        },
        {
          label: "vite desktop update repository env var",
          file: "apps/web/vite.config.ts",
          from: "process.env.ECHO_DESKTOP_UPDATE_REPOSITORY",
          to: "process.env.T3CODE_DESKTOP_UPDATE_REPOSITORY",
          expectedFailure: /vite\.config\.ts.*T3CODE_DESKTOP_UPDATE_REPOSITORY/u,
        },
        {
          label: "boot error download and issue links",
          file: "apps/web/src/lib/bootError.ts",
          from: 'const ISSUE_URL = "https://github.com/rodolphebarbanneau/echo/issues/new";',
          to: 'const ISSUE_URL = "https://github.com/pingdotgg/t3code/issues/new";',
          expectedFailure: /bootError\.ts.*pingdotgg\/t3code/u,
        },
        {
          label: "update launch failure notice",
          file: "apps/web/src/components/sidebar/updateEverythingRun.tsx",
          from: "Echo is still on ${{ current: ECHO_VERSION }}.",
          to: "T3 Code is still on ${{ current: ECHO_VERSION }}.",
          expectedFailure: /updateEverythingRun\.tsx.*T3 Code is still on/u,
        },
        {
          label: "update dialog header",
          file: "apps/web/src/components/sidebar/UpdateEverythingDialog.tsx",
          from: '<span role="columnheader">Echo</span>',
          to: '<span role="columnheader">T3 Code</span>',
          expectedFailure: /UpdateEverythingDialog\.tsx.*T3 Code/u,
        },
        {
          label: "update track switch notice",
          file: "apps/web/src/components/settings/UpdateTrackSwitchDialog.tsx",
          from: "If Echo does not reopen after it restarts, open it again.",
          to: "If T3 Code does not reopen after it restarts, open it again.",
          expectedFailure: /UpdateTrackSwitchDialog\.tsx.*If T3 Code does not reopen/u,
        },
        {
          label: "server update confirmation dialog",
          file: "apps/web/src/components/ServerUpdateAction.tsx",
          from: "Update the desktop app that runs",
          to: "Update the T3 Code desktop app that runs",
          expectedFailure: /ServerUpdateAction\.tsx.*T3 Code desktop app/u,
        },
        {
          label: "desktop managed updates fallback copy",
          file: "apps/desktop/src/updates/DesktopUpdates.ts",
          from: '"Your administrator manages Echo updates."',
          to: '"Your administrator manages T3 Code updates."',
          expectedFailure: /DesktopUpdates\.ts.*Your administrator manages T3 Code updates\./u,
        },
        {
          label: "desktop custom frontend license link",
          file: "apps/desktop/src/window/DesktopFrontendPages.ts",
          from: 'export const TERMS = "https://github.com/rodolphebarbanneau/echo/blob/main/LICENSE";',
          to: 'export const TERMS = "https://t3.codes/terms-of-service#liability";',
          expectedFailure: /DesktopFrontendPages\.ts.*t3\.codes\/terms-of-service/u,
        },
        {
          label: "server agentFeedback capability",
          file: "apps/server/src/environment/ServerEnvironment.ts",
          from: "agentFeedback: false,",
          to: "agentFeedback: true,",
          expectedFailure: /ServerEnvironment\.ts.*agentFeedback: true/u,
        },
        {
          label: "server triage clone repository",
          file: "apps/server/src/triage/TriageService.ts",
          from: 'const T3CODE_REPOSITORY_URL = "https://github.com/rodolphebarbanneau/echo";',
          to: 'const T3CODE_REPOSITORY_URL = "https://github.com/pingdotgg/t3code";',
          expectedFailure: /TriageService\.ts.*pingdotgg\/t3code/u,
        },
        {
          label: "server triage seed playbook",
          file: "apps/server/src/triage/triagePrompt.ts",
          from: "${ECHO_TRIAGE_PLAYBOOK}",
          to: "${TRIAGE_PLAYBOOK}",
          expectedFailure: /triagePrompt\.ts.*\$\{TRIAGE_PLAYBOOK\}/u,
        },
        {
          label: "server triage playbook issue link",
          file: "apps/server/src/echo/integration/echoTriage.ts",
          from: "https://github.com/rodolphebarbanneau/echo/issues/new",
          to: "https://github.com/pingdotgg/t3code/issues/new",
          expectedFailure: /echoTriage\.ts.*pingdotgg\/t3code/u,
        },
        {
          label: "server triage context repo link",
          file: "apps/server/src/triage/triagePrompt.ts",
          from: "- Repo: https://github.com/rodolphebarbanneau/echo",
          to: "- Repo: https://github.com/pingdotgg/t3code",
          expectedFailure: /triagePrompt\.ts.*pingdotgg\/t3code/u,
        },
        {
          label: "upstream MIT attribution notice",
          file: "apps/web/src/branding.ts",
          from: "T3 Tools, Inc.",
          to: "Example Corp.",
          expectedFailure: /src\/branding\.ts.*T3 Tools, Inc\./u,
        },
        {
          label: "T3 worker CLI installer compatibility",
          file: "apps/web/src/components/InstallT3Commands.tsx",
          from: "https://t3.codes/install.sh",
          to: "https://example.invalid/install.sh",
          expectedFailure: /InstallT3Commands\.tsx.*https:\/\/t3\.codes\/install\.sh/u,
        },
        {
          label: "T3 project schema compatibility",
          file: "packages/contracts/src/t3ProjectFile.ts",
          from: "https://t3.codes/schema/t3.json",
          to: "https://example.invalid/schema/t3.json",
          expectedFailure: /t3ProjectFile\.ts.*compatibility URL/u,
        },
        {
          label: "T3 desktop origin CORS compatibility",
          file: "apps/server/src/httpCors.ts",
          from: '"t3code://app"',
          to: '"removed://app"',
          expectedFailure: /httpCors\.ts.*"t3code:\/\/app"/u,
        },
      ];

      for (const item of cases) {
        const fullPath = Path.join(tempDir, item.file);
        const original = Fs.readFileSync(fullPath, "utf8");
        assert.ok(
          original.includes(item.from),
          `Fixture mismatch for ${item.label} in ${item.file}`,
        );
        Fs.writeFileSync(fullPath, original.replace(item.from, item.to));
        try {
          const failures = verifyBranding({ buildDir: tempDir });
          assert.ok(
            failures.some((failure) => item.expectedFailure.test(failure)),
            `Expected verifyBranding to flag ${item.label}, got: ${JSON.stringify(failures)}`,
          );
        } finally {
          Fs.writeFileSync(fullPath, original);
        }
      }
    },
  );
});
