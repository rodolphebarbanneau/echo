/** Verify a candidate in isolation. Adoption is a separate, reviewed change. */
import * as Fs from "node:fs";
import { tmpdir } from "node:os";
import * as Path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { offlineEnvironment } from "./offline-environment.ts";
import {
  contractChanges,
  inspectOverlay,
  nativeTree,
  type Inventory,
  type OverlayManifest,
} from "./overlay-inventory.ts";

const root = Path.resolve(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(Fs.readFileSync(Path.join(root, file), "utf8"));
const pin: OverlayManifest = read("overlay/manifest.json");
const reviewed: Inventory["contract"] = read("overlay/native-files.json");
const upstream = Path.join(root, "upstream/t3code");
const requested = process.argv[2] ?? "pin";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
}

function candidateRef() {
  if (requested === "pin") return pin.upstreamPin;
  if (requested === "nightly") return "main";
  if (requested === "stable") {
    const versions = git(upstream, "ls-remote", "--tags", "--refs", "origin", "v*")
      .split("\n")
      .map((line) => line.split("refs/tags/")[1] ?? "")
      .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    if (!versions.length) throw new Error("No stable upstream tags found.");
    return versions.at(-1)!;
  }
  if (!/^(?:v\d+\.\d+\.\d+(?:-[\w.-]+)?|[a-f0-9]{40})$/.test(requested)) {
    throw new Error("Expected pin, stable, nightly, an upstream version tag or full commit.");
  }
  return requested;
}

// Ancestor node_modules can mask missing dependencies and invalidate desktop self-checks.
export function createCandidateDirectory() {
  const systemTemp =
    process.platform === "win32" ? Path.join(process.env.SystemRoot!, "Temp") : "/var/tmp";
  for (const dir of new Set([tmpdir(), systemTemp])) {
    if (!Fs.existsSync(dir)) continue;
    const base = Fs.realpathSync(dir);
    for (let parent = base; ; parent = Path.dirname(parent)) {
      if (Fs.existsSync(Path.join(parent, "node_modules"))) break;
      if (Path.dirname(parent) === parent)
        return Fs.mkdtempSync(Path.join(base, "echo-candidate-"));
    }
  }
  throw new Error(
    "Set TMPDIR (TEMP on Windows) to a directory with no node_modules in it or its parents.",
  );
}

/** Only repository sources belong in a candidate. Never reuse build output or installed packages. */
export function copyCandidateSources(candidate: string) {
  const inputs = git(
    root,
    "--no-optional-locks",
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "overlay",
    "packages",
    "scripts",
    "evals",
    "assets",
    "site/package.json",
    "site/downloads.ts",
    "deploy",
    "package.json",
    ".dockerignore",
  );
  for (const file of inputs.split("\0").filter(Boolean)) {
    const source = Path.join(root, file);
    if (!Fs.lstatSync(source, { throwIfNoEntry: false })?.isFile()) continue;
    const dest = Path.join(candidate, file);
    Fs.mkdirSync(Path.dirname(dest), { recursive: true });
    Fs.copyFileSync(source, dest);
  }
}

// read-tree populates the index. The detached build worktree can be created from the
// commit alone, but repository tests and release tools also read these pristine files.
export function copyNativeInputs(candidate: string, repo: string, sha: string) {
  for (const file of [
    "apps/web/src/components/ThreadRouteView.tsx",
    "scripts/build-desktop-artifact.ts",
    "scripts/lib/update-manifest.ts",
  ]) {
    const contents = execFileSync("git", ["cat-file", "blob", sha + ":" + file], {
      cwd: repo,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "file" },
      windowsHide: true,
    });
    const dest = Path.join(candidate, "upstream/t3code", file);
    Fs.mkdirSync(Path.dirname(dest), { recursive: true });
    Fs.writeFileSync(dest, contents, { flag: "wx" });
  }
}

/** Load the real repository test imports and exercise the source-only checks before installation. */
export function verifyCandidateInputs(candidate: string) {
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-name-pattern=^(the Docker context|the shell's open-thread family|local Windows packaging|the pinned packager|downloads select )",
      "scripts/repository.test.ts",
    ],
    {
      cwd: candidate,
      env: offlineEnvironment(Path.join(candidate, ".preflight")),
      windowsHide: true,
      encoding: "utf8",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error("Isolated candidate source checks failed.\n" + result.stdout + result.stderr);
  }
}

function main() {
  const start = Date.now();
  Fs.mkdirSync(Path.join(root, ".build"), { recursive: true });
  const candidate = createCandidateDirectory();
  const notes: string[] = [];
  function log(message: string) {
    console.log(message);
    notes.push(message);
  }
  function command(...args: string[]) {
    log("Running " + args.join(" "));
    execFileSync(process.execPath, args, { cwd: candidate, stdio: "inherit" });
  }

  try {
    const ref = candidateRef();
    const local = Path.join(candidate, "upstream/t3code");
    Fs.mkdirSync(local, { recursive: true });
    git(local, "init", "-q");
    git(
      local,
      "fetch",
      "--no-tags",
      "--depth=1",
      requested === "pin" ? upstream : "https://github.com/pingdotgg/t3code.git",
      requested === "pin" ? pin.upstreamCommit : ref,
    );
    const sha = git(local, "rev-parse", "FETCH_HEAD^{commit}");
    log("Testing " + ref + " at " + sha + " against production " + pin.upstreamCommit);
    // Drift analysis only needs the index. The generated tree performs the single full checkout.
    git(local, "read-tree", sha);

    copyCandidateSources(candidate);
    const manifest = { ...pin, upstreamPin: ref, upstreamCommit: sha };
    Fs.writeFileSync(
      Path.join(candidate, "overlay/manifest.json"),
      JSON.stringify(manifest, null, 2),
    );
    const inventory = inspectOverlay(candidate, manifest, nativeTree(local, sha));
    log("Footprint " + JSON.stringify(inventory.counts));
    const drift = contractChanges(reviewed, inventory.contract);
    for (const entry of drift) log("Review " + entry);
    if (drift.length) {
      // Still locate the first patch conflict, without installing anything
      // from a candidate that has changed a reviewed input.
      const conflicts: string[] = [];
      for (const file of manifest.patches) {
        log("Checking " + file);
        try {
          git(local, "apply", "--cached", "--whitespace=nowarn", Path.join(candidate, file));
        } catch (error) {
          conflicts.push(file);
          log(String(error));
        }
      }
      log(
        "Conflicts in manifest order (including possible cascading failures): " +
          (conflicts.join(", ") || "none"),
      );
      throw new Error("Native files changed. Review the upstream diff before updating any hashes.");
    }

    log("Checking isolated repository imports and native inputs before installation.");
    copyNativeInputs(candidate, local, sha);
    verifyCandidateInputs(candidate);
    command("scripts/overlay.ts", "apply");
    command("scripts/overlay.ts", "check");
    command("scripts/check-branding.ts");
    command("scripts/run-in-build.ts", "tc");
    command("scripts/run-in-build.ts", "--filter", "t3", "build");
    command(".build/t3code/apps/desktop/scripts/ensure-electron-runtime.mjs");
    command(".build/t3code/apps/web/node_modules/playwright/cli.js", "install", "chromium");
    for (const task of ["test", "test:native"]) {
      if (process.env.CI && process.platform === "linux") {
        execFileSync(
          "bash",
          ["scripts/ci-offline.sh", process.execPath, "scripts/run-in-build.ts", task],
          { cwd: candidate, stdio: "inherit" },
        );
      } else command("scripts/run-in-build.ts", task);
    }
    log("Candidate verified. Production submodule and manifest unchanged.");
  } catch (error) {
    log("Review required. " + String(error));
    process.exitCode = 1;
  } finally {
    log("Elapsed seconds " + Math.round((Date.now() - start) / 1000));
    const report = notes.join("\n") + "\n";
    const label = /^[a-zA-Z0-9._-]{1,80}$/.test(requested) ? requested : "invalid";
    Fs.writeFileSync(Path.join(root, ".build", "upstream-" + label + ".txt"), report);
    if (process.env.GITHUB_STEP_SUMMARY) {
      Fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        "\n### Upstream " + label + "\n\n" + report.replace(/^/gm, "    "),
      );
    }
    Fs.rmSync(candidate, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 });
  }
}

if (import.meta.main) main();
