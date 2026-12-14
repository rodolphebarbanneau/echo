import * as Fs from "node:fs";
import * as Path from "node:path";
import { BUILD_DIR, REPO_ROOT } from "../../shared/paths.ts";

export const BUILD_WEB_SRC = Path.join(BUILD_DIR, "apps/web/src");
export const OVERLAY_WEB_SRC = Path.join(REPO_ROOT, "overlay", "web", "src");

interface ViteManifestEntry {
  readonly file: string;
  readonly name?: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly isDynamicEntry?: boolean;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
  readonly css?: readonly string[];
}

export type ViteManifest = Readonly<Record<string, ViteManifestEntry>>;

export function readManifest(distDir: string): ViteManifest | null {
  const manifestPath = Path.join(distDir, ".vite", "manifest.json");
  if (!Fs.existsSync(manifestPath)) return null;
  return JSON.parse(Fs.readFileSync(manifestPath, "utf8")) as ViteManifest;
}
