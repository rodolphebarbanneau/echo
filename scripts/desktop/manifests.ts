#!/usr/bin/env node
/**
 * Merges two architecture-specific Electron updater manifests (e.g. macOS arm64 + x64)
 * into a single multi-arch manifest using upstream T3 Code's pure `update-manifest.ts` helpers.
 *
 * Usage:
 *   node scripts/desktop/manifests.ts <mac|win> <primary-path> <secondary-path> [output-path]
 */
import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import {
  mergeUpdateManifests,
  parseUpdateManifest,
  serializeUpdateManifest,
} from "../../upstream/t3code/scripts/lib/update-manifest.ts";

function main(): void {
  const [platform, primaryArg, secondaryArg, outputArg] = Process.argv.slice(2);
  if ((platform !== "mac" && platform !== "win") || !primaryArg || !secondaryArg) {
    console.error(
      "Usage: node scripts/desktop/manifests.ts <mac|win> <primary-path> <secondary-path> [output-path]",
    );
    Process.exit(1);
  }

  const platformLabel = platform === "mac" ? "macOS" : "Windows";
  const primaryPath = Path.resolve(primaryArg);
  const secondaryPath = Path.resolve(secondaryArg);
  const outputPath = Path.resolve(outputArg ?? primaryArg);

  const primary = parseUpdateManifest(
    Fs.readFileSync(primaryPath, "utf8"),
    primaryPath,
    platformLabel,
  );
  const secondary = parseUpdateManifest(
    Fs.readFileSync(secondaryPath, "utf8"),
    secondaryPath,
    platformLabel,
  );
  const merged = mergeUpdateManifests(primary, secondary, platformLabel);
  Fs.writeFileSync(outputPath, serializeUpdateManifest(merged, { platformLabel }), "utf8");
  console.log(
    `[merge-update-manifests] Merged ${platformLabel} manifest (${merged.files.length} file entries) -> ${outputPath}`,
  );
}

if (import.meta.main) main();
