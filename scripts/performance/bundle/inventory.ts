import * as Fs from "node:fs";
import * as Path from "node:path";
import { round2 } from "../shared/statistics.ts";

function walkFiles(dir: string, skipDirNames: ReadonlySet<string> = new Set()): string[] {
  if (!Fs.existsSync(dir)) return [];
  const results: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of Fs.readdirSync(current, { withFileTypes: true })) {
      const full = Path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirNames.has(entry.name)) stack.push(full);
      } else if (entry.isFile()) {
        results.push(full);
      }
    }
  }
  return results;
}

export interface BundleAssetSummary {
  readonly name: string;
  readonly sizeKB: number;
}

export interface ClientBundleInventory {
  readonly directory: string;
  readonly indexHtmlKB: number;
  readonly runtimeAssetCount: number;
  readonly runtimeTotalMB: number;
  readonly jsCount: number;
  readonly jsTotalMB: number;
  readonly cssCount: number;
  readonly cssTotalKB: number;
  readonly wasmCount: number;
  readonly wasmTotalKB: number;
  readonly fontCount: number;
  readonly fontTotalKB: number;
  readonly sourceMapCount: number;
  readonly sourceMapTotalMB: number;
  readonly entryScripts: readonly string[];
  readonly entryModulePreloads: readonly string[];
  readonly topJsChunks: readonly BundleAssetSummary[];
  readonly topCssChunks: readonly BundleAssetSummary[];
}

export function inventoryClientBundle(clientDir: string): ClientBundleInventory {
  const files = walkFiles(clientDir);
  let runtimeBytes = 0;
  let runtimeCount = 0;
  let jsBytes = 0;
  let jsCount = 0;
  let cssBytes = 0;
  let cssCount = 0;
  let wasmBytes = 0;
  let wasmCount = 0;
  let fontBytes = 0;
  let fontCount = 0;
  let mapBytes = 0;
  let mapCount = 0;
  const jsFiles: Array<{ name: string; size: number }> = [];
  const cssFiles: Array<{ name: string; size: number }> = [];

  for (const file of files) {
    const size = Fs.statSync(file).size;
    const rel = Path.relative(clientDir, file).replaceAll("\\", "/");
    if (rel.endsWith(".map")) {
      mapCount += 1;
      mapBytes += size;
      continue;
    }
    runtimeCount += 1;
    runtimeBytes += size;
    if (rel.endsWith(".js") || rel.endsWith(".mjs")) {
      jsCount += 1;
      jsBytes += size;
      jsFiles.push({ name: Path.basename(rel), size });
    } else if (rel.endsWith(".css")) {
      cssCount += 1;
      cssBytes += size;
      cssFiles.push({ name: Path.basename(rel), size });
    } else if (rel.endsWith(".wasm")) {
      wasmCount += 1;
      wasmBytes += size;
    } else if (/\.(?:woff2?|ttf|otf)$/iu.test(rel)) {
      fontCount += 1;
      fontBytes += size;
    }
  }

  let indexHtmlKB = 0;
  const entryScripts: string[] = [];
  const entryModulePreloads: string[] = [];
  const indexPath = Path.join(clientDir, "index.html");
  if (Fs.existsSync(indexPath)) {
    const html = Fs.readFileSync(indexPath, "utf8");
    indexHtmlKB = round2(Buffer.byteLength(html, "utf8") / 1024);
    for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/gu)) {
      entryScripts.push(match[1]!);
    }
    for (const match of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/gu)) {
      entryModulePreloads.push(match[1]!);
    }
  }

  jsFiles.sort((a, b) => b.size - a.size);
  cssFiles.sort((a, b) => b.size - a.size);

  return {
    directory: clientDir,
    indexHtmlKB,
    runtimeAssetCount: runtimeCount,
    runtimeTotalMB: round2(runtimeBytes / 1024 ** 2),
    jsCount,
    jsTotalMB: round2(jsBytes / 1024 ** 2),
    cssCount,
    cssTotalKB: round2(cssBytes / 1024),
    wasmCount,
    wasmTotalKB: round2(wasmBytes / 1024),
    fontCount,
    fontTotalKB: round2(fontBytes / 1024),
    sourceMapCount: mapCount,
    sourceMapTotalMB: round2(mapBytes / 1024 ** 2),
    entryScripts,
    entryModulePreloads,
    topJsChunks: jsFiles.slice(0, 15).map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
    topCssChunks: cssFiles
      .slice(0, 8)
      .map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
  };
}

export interface DesktopBundleInventory {
  readonly distElectronTotalMB: number;
  readonly distElectronSourceMapsMB: number;
  readonly serverDistTotalMB: number;
  readonly distElectronFiles: readonly BundleAssetSummary[];
  readonly serverDistTopFiles: readonly BundleAssetSummary[];
}

export function inventoryDesktopBundle(
  distElectronDir: string,
  serverDistDir: string,
): DesktopBundleInventory {
  const electronFiles = walkFiles(distElectronDir);
  let electronRuntime = 0;
  let electronMaps = 0;
  const electronList: Array<{ name: string; size: number }> = [];
  for (const file of electronFiles) {
    const size = Fs.statSync(file).size;
    const rel = Path.relative(distElectronDir, file).replaceAll("\\", "/");
    if (rel.endsWith(".map")) {
      electronMaps += size;
    } else {
      electronRuntime += size;
      electronList.push({ name: rel, size });
    }
  }
  electronList.sort((a, b) => b.size - a.size);

  const serverFiles = walkFiles(serverDistDir, new Set(["client"]));
  let serverRuntime = 0;
  const serverList: Array<{ name: string; size: number }> = [];
  for (const file of serverFiles) {
    const size = Fs.statSync(file).size;
    const rel = Path.relative(serverDistDir, file).replaceAll("\\", "/");
    if (rel.endsWith(".map")) continue;
    serverRuntime += size;
    serverList.push({ name: rel, size });
  }
  serverList.sort((a, b) => b.size - a.size);

  return {
    distElectronTotalMB: round2(electronRuntime / 1024 ** 2),
    distElectronSourceMapsMB: round2(electronMaps / 1024 ** 2),
    serverDistTotalMB: round2(serverRuntime / 1024 ** 2),
    distElectronFiles: electronList
      .slice(0, 15)
      .map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
    serverDistTopFiles: serverList
      .slice(0, 15)
      .map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
  };
}
