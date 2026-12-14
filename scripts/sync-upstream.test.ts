// Run with node --test scripts/sync-upstream.test.ts in a checkout with the pinned submodule.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import type { OverlayManifest } from "./overlay-inventory.ts";
import {
  copyCandidateSources,
  copyNativeInputs,
  createCandidateDirectory,
  verifyCandidateInputs,
} from "./sync-upstream.ts";

test("the isolated upstream candidate can load repository checks before installing dependencies", async (t) => {
  const root = resolve(import.meta.dirname, "..");
  const candidate = createCandidateDirectory();
  t.after(() => fs.rmSync(candidate, { recursive: true, force: true, maxRetries: 3 }));
  copyCandidateSources(candidate);
  const manifest: OverlayManifest = JSON.parse(
    fs.readFileSync(join(candidate, "overlay/manifest.json"), "utf8"),
  );
  // Read the same Git objects an index-only fetch supplies. No fetch, checkout or install.
  copyNativeInputs(candidate, join(root, "upstream/t3code"), manifest.upstreamCommit);
  for (const path of [
    ".git",
    ".build",
    "node_modules",
    "site/node_modules",
    "site/out",
    "upstream/t3code/.git",
  ]) {
    assert.equal(fs.existsSync(join(candidate, path)), false, path);
  }
  for (const file of [
    "site/package.json",
    "upstream/t3code/scripts/lib/update-manifest.ts",
    manifest.lockfile,
    ...manifest.patches,
  ]) {
    assert.ok(fs.statSync(join(candidate, file)).isFile(), file);
  }
  verifyCandidateInputs(candidate);

  for (const file of [
    "site/downloads.ts",
    "upstream/t3code/apps/web/src/components/ThreadRouteView.tsx",
    "upstream/t3code/scripts/build-desktop-artifact.ts",
  ]) {
    await t.test("reports the missing " + file, () => {
      const path = join(candidate, file);
      const original = fs.readFileSync(path);
      fs.unlinkSync(path);
      try {
        assert.throws(
          () => verifyCandidateInputs(candidate),
          (error: unknown) =>
            error instanceof Error &&
            error.message.includes("Isolated candidate source checks failed") &&
            error.message.includes(basename(file)),
        );
      } finally {
        fs.writeFileSync(path, original);
      }
    });
  }

  await t.test("rejects a Windows monitor patch mismatch before installation", () => {
    const packager = join(candidate, "upstream/t3code/scripts/build-desktop-artifact.ts");
    const source = fs.readFileSync(packager, "utf8");
    // Keep the original target string but break the Windows-only exact replacement.
    const changed = source.replace(
      '"native/resource-monitor/target",',
      '"native/resource-monitor/target" ,',
    );
    assert.notEqual(changed, source);
    fs.writeFileSync(packager, changed);
    try {
      assert.throws(() => verifyCandidateInputs(candidate), /standalone Windows resource monitor/);
    } finally {
      fs.writeFileSync(packager, source);
    }
  });

  await t.test("reports a broken transitive import in a copied module", () => {
    const downloads = join(candidate, "site/downloads.ts");
    fs.appendFileSync(downloads, '\nimport "./missing-platform.ts";\n');
    assert.throws(() => verifyCandidateInputs(candidate), /missing-platform\.ts/);
  });
});
