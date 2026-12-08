import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";
import { resolveVpBinary } from "./overlay.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const UPSTREAM_DIR = Path.join(REPO_ROOT, "upstream", "t3code");
const MANIFEST_PATH = Path.join(REPO_ROOT, "overlay", "manifest.json");

function runInherit(cmd: string, args: ReadonlyArray<string>, cwd: string): void {
  execFileSync(cmd, [...args], { cwd, stdio: "inherit" });
}

function runCapture(cmd: string, args: ReadonlyArray<string>, cwd: string): string {
  return execFileSync(cmd, [...args], { cwd, encoding: "utf8" }).trim();
}

function main(): void {
  const targetRef = Process.argv[2];
  if (!targetRef) {
    console.error("Usage: node scripts/sync-upstream.ts <release-tag-or-commit>");
    Process.exit(1);
  }

  console.log(`[sync-upstream] Fetching ${targetRef} in upstream/t3code...`);
  runInherit("git", ["fetch", "--depth", "1", "origin", targetRef], UPSTREAM_DIR);
  runInherit("git", ["checkout", "FETCH_HEAD"], UPSTREAM_DIR);
  const sha = runCapture("git", ["rev-parse", "HEAD"], UPSTREAM_DIR);

  const manifest = JSON.parse(Fs.readFileSync(MANIFEST_PATH, "utf8")) as {
    upstreamPin: string;
    upstreamCommit: string;
    buildDir: string;
  };
  manifest.upstreamPin = targetRef;
  manifest.upstreamCommit = sha;
  Fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`[sync-upstream] Pinned manifest to ${targetRef} (${sha}).`);

  runInherit("node", ["scripts/overlay.ts", "apply", "--fresh"], REPO_ROOT);
  const buildDir = Path.join(REPO_ROOT, manifest.buildDir);
  const vp = resolveVpBinary();
  runInherit(vp, ["run", "tc"], buildDir);
  runInherit("node", ["scripts/check-branding.ts"], REPO_ROOT);
  console.log(`[sync-upstream] Successfully verified pin ${targetRef} (${sha}).`);
}

main();
