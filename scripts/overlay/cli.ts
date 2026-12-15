import { resolveVpBinary } from "../shared/toolchain.ts";
import { assertBuildTarget, ensureBuildWorktree, git, UPSTREAM_DIR } from "./worktree.ts";
import { applyCopies, applyDependencies, watchOverlay } from "./sources.ts";
import { checkOverlay } from "./verify.ts";
import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";

import {
  contractChanges,
  inspectOverlay,
  nativeTree,
  PATCH_LIMITS,
  type Inventory,
  type OverlayManifest,
} from "./inventory.ts";

import { REPO_ROOT } from "../shared/paths.ts";
const MANIFEST_PATH = Path.join(REPO_ROOT, "overlay", "manifest.json");

function loadManifest(): OverlayManifest {
  return JSON.parse(Fs.readFileSync(MANIFEST_PATH, "utf8")) as OverlayManifest;
}

function verifyNativeFiles(manifest: OverlayManifest, command: string) {
  const inventory = inspectOverlay(
    REPO_ROOT,
    manifest,
    nativeTree(UPSTREAM_DIR, manifest.upstreamCommit),
  );
  if (command === "inventory") {
    console.log(
      JSON.stringify(Process.argv.includes("--contract") ? inventory.contract : inventory, null, 2),
    );
    return;
  }
  const expected: Inventory["contract"] = JSON.parse(
    Fs.readFileSync(Path.join(REPO_ROOT, "overlay/native-files.json"), "utf8"),
  );
  const changes = contractChanges(expected, inventory.contract);
  if (changes.length) {
    throw new Error(
      "Review native inputs or patch order before updating overlay/native-files.json:\n" +
        changes.join("\n"),
    );
  }
}

function readPatches(manifest: OverlayManifest) {
  let totalChangedLines = 0;
  if (manifest.patches.length > PATCH_LIMITS.files) {
    throw new Error(
      `Patch budget exceeded: ${manifest.patches.length} > ${PATCH_LIMITS.files} patches`,
    );
  }
  const patches = manifest.patches.map((relPatch) => {
    const patchPath = Path.join(REPO_ROOT, relPatch);
    const patchText = Fs.readFileSync(patchPath, "utf8").replace(/\r\n/g, "\n");
    for (const line of patchText.split("\n")) {
      if (
        (line.startsWith("+") && !line.startsWith("+++")) ||
        (line.startsWith("-") && !line.startsWith("---"))
      ) {
        totalChangedLines += 1;
      }
    }
    return { relPatch, patchText };
  });
  const lineBudget = PATCH_LIMITS.changedLines;
  if (totalChangedLines > lineBudget) {
    throw new Error(`Patch budget exceeded: ${totalChangedLines} > ${lineBudget} changed lines`);
  }
  console.log(
    `[overlay] Checked ${patches.length} patches (${totalChangedLines}/${lineBudget} lines budgeted).`,
  );
  return patches;
}

function applyPatches(
  buildDir: string,
  manifest: OverlayManifest,
  patches: ReturnType<typeof readPatches>,
): void {
  for (const { relPatch, patchText } of patches) {
    try {
      execFileSync("git", ["apply", "--whitespace=nowarn", "-"], {
        cwd: buildDir,
        input: patchText,
        stdio: "pipe",
      });
    } catch (error) {
      throw new Error(
        `Failed to apply patch ${relPatch} against upstream ${manifest.upstreamPin} (${manifest.upstreamCommit}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

function installDependencies(buildDir: string, skipInstall: boolean): void {
  if (skipInstall) {
    console.log("[overlay] Skipping dependency install (--no-install).");
    return;
  }
  console.log("[overlay] Installing dependencies with frozen overlay lockfile...");
  execFileSync(resolveVpBinary(), ["i", "--frozen-lockfile"], { cwd: buildDir, stdio: "inherit" });
}

function main(): void {
  const args = Process.argv.slice(2);
  const command = args[0] ?? "apply";
  const skipInstall = args.includes("--no-install");
  const forceReset = args.includes("--fresh") || command === "reset";
  const manifest = loadManifest();
  const buildDir = Path.join(REPO_ROOT, manifest.buildDir);
  assertBuildTarget(buildDir);

  if (command === "reset") {
    if (Fs.existsSync(buildDir)) {
      git(["worktree", "remove", "--force", buildDir], UPSTREAM_DIR);
    }
    console.log(`[overlay] Reset ${manifest.buildDir}.`);
    return;
  }

  const patches = command === "inventory" ? [] : readPatches(manifest);
  verifyNativeFiles(manifest, command);
  if (command === "inventory") return;

  if (command === "check") {
    checkOverlay(buildDir, manifest, patches);
    return;
  }

  if (command === "sync") {
    if (!Fs.existsSync(buildDir)) {
      throw new Error(`Build tree missing at ${buildDir}. Run overlay apply first.`);
    }
    applyCopies(buildDir, manifest);
    applyDependencies(buildDir, manifest);
    return;
  }

  if (command === "watch") {
    watchOverlay(buildDir, manifest);
    return;
  }

  if (command === "apply") {
    ensureBuildWorktree(buildDir, manifest.upstreamCommit, forceReset);
    applyCopies(buildDir, manifest);
    applyPatches(buildDir, manifest, patches);
    applyDependencies(buildDir, manifest);
    installDependencies(buildDir, skipInstall);
    console.log(`[overlay] Ready at ${buildDir}`);
    return;
  }

  throw new Error(
    `Unknown overlay command: ${command}. Expected: apply | sync | watch | check | inventory | reset`,
  );
}

if (Process.argv[1] && Path.resolve(Process.argv[1]) === Path.resolve(import.meta.filename)) {
  main();
}
