import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Zlib from "node:zlib";
import { BUILD_WEB_SRC, readManifest, type ViteManifest } from "./manifest.ts";

interface SourceMapFile {
  readonly sources?: readonly string[];
  readonly sourcesContent?: readonly (string | null)[];
}

interface ChunkMetrics {
  readonly key: string;
  readonly file: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly dynamicImportCount: number;
}

interface SubsystemAttribution {
  readonly subsystem: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly sourceCount: number;
}

export interface BuiltGraphReport {
  readonly distDir: string;
  readonly entryIndexJs: {
    readonly chunkCount: number;
    readonly rawBytes: number;
    readonly gzipBytes: number;
  };
  readonly mainBootJs: {
    readonly chunkCount: number;
    readonly rawBytes: number;
    readonly gzipBytes: number;
    readonly topChunks: readonly ChunkMetrics[];
  };
  readonly mainBootCss: {
    readonly fileCount: number;
    readonly rawBytes: number;
    readonly gzipBytes: number;
  };
  readonly chatRouteDeltaJs: {
    readonly chunkCount: number;
    readonly rawBytes: number;
    readonly gzipBytes: number;
  };
  readonly splitRouteChunkCount: number;
  readonly topSplitRoutes: readonly {
    readonly routeKey: string;
    readonly file: string;
    readonly rawBytes: number;
    readonly gzipBytes: number;
  }[];
  readonly bootSubsystems: readonly SubsystemAttribution[];
  readonly t3ReexportModulesInBoot: {
    readonly inBoot: number;
    readonly outOfBoot: number;
  };
}

function collectStaticManifestKeys(
  manifest: ViteManifest,
  entryKey: string,
  visited = new Set<string>(),
): Set<string> {
  if (visited.has(entryKey)) return visited;
  visited.add(entryKey);
  const entry = manifest[entryKey];
  if (!entry) return visited;
  for (const imp of entry.imports ?? []) {
    collectStaticManifestKeys(manifest, imp, visited);
  }
  return visited;
}

function measureFileSizes(filePath: string): { rawBytes: number; gzipBytes: number } {
  const buf = Fs.readFileSync(filePath);
  return {
    rawBytes: buf.length,
    gzipBytes: Zlib.gzipSync(buf).length,
  };
}

function classifyBundleSource(sourcePath: string): string {
  const norm = sourcePath.replaceAll("\\", "/");
  const nm = norm.lastIndexOf("node_modules/");
  if (nm !== -1) {
    const rest = norm.slice(nm + "node_modules/".length);
    const parts = rest.split("/");
    const pkg = parts[0]?.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "npm");
    if (pkg === "lucide-react") return "lucide-react (icons)";
    if (pkg.startsWith("@tiptap/") || pkg.startsWith("prosemirror-")) {
      return "ChatView / Tiptap + ProseMirror";
    }
    if (pkg === "@pierre/diffs") return "@pierre/diffs";
    if (pkg === "@pierre/words") return "@pierre/words";
    if (pkg === "unbash") return "unbash";
    if (pkg === "react-day-picker" || pkg === "@daypicker/react" || pkg === "date-fns") {
      return "Calendar (DayPicker + date-fns)";
    }
    if (pkg.startsWith("@clerk/")) return "@clerk/* (upstream)";
    if (pkg === "@legendapp/list") return "@legendapp/list (upstream)";
    if (
      pkg === "effect" ||
      pkg.startsWith("@effect/") ||
      pkg === "react" ||
      pkg === "react-dom" ||
      pkg.startsWith("@base-ui/")
    ) {
      return "Core runtime (effect / react / base-ui)";
    }
    return "Other npm packages";
  }
  const srcIdx = norm.indexOf("/src/");
  if (srcIdx !== -1) {
    const rel = norm.slice(srcIdx + "/src/".length);
    if (rel.startsWith("echo/orbit/")) return "Echo View: OrbitView";
    if (rel.startsWith("echo/boards/")) return "Echo View: BoardView";
    if (rel.startsWith("echo/actions/")) return "Echo View: ActionView";
    if (rel.startsWith("echo/goals/")) return "Echo View: GoalView";
    if (rel.startsWith("echo/orchestrator/")) return "Echo View: Orchestrator";
    if (rel.startsWith("echo/widgets/")) return "Echo View: Widgets";
    if (rel.startsWith("echo/fleet/")) return "Echo View: Fleet";
    if (rel.startsWith("echo/sidebar/")) return "Echo Shell: Sidebar";
    if (rel.startsWith("echo/")) return "Echo Shell: Core/Other";
    if (rel.startsWith("components/settings/")) return "Upstream: components/settings/*";
    if (
      rel === "components/ChatView.tsx" ||
      rel.startsWith("components/chat/") ||
      rel === "components/ThreadRouteView.tsx" ||
      rel.startsWith("components/Composer")
    ) {
      return "Upstream: ChatView + components/chat/*";
    }
    if (
      rel.startsWith("components/diffs/") ||
      rel === "components/ChatMarkdown.tsx" ||
      rel.startsWith("markdown/")
    ) {
      return "Upstream: Diffs + ChatMarkdown";
    }
    if (rel.startsWith("components/pullRequest/")) return "Upstream: components/pullRequest/*";
    if (rel.startsWith("components/files/")) return "Upstream: components/files/*";
    if (rel.startsWith("components/ui/calendar")) return "Calendar (DayPicker + date-fns)";
    if (rel === "lib/lucideIconByName.ts") return "lucide-react (icons)";
    return "Upstream: Core App Shell / Sidebar / State";
  }
  if (norm.includes("/packages/")) return "Workspace packages";
  return "Other / bundler runtime";
}

export function analyzeBuiltDist(distDir: string): BuiltGraphReport | null {
  const manifest = readManifest(distDir);
  if (!manifest) return null;

  const sizeCache = new Map<string, { rawBytes: number; gzipBytes: number }>();
  const getSizes = (relFile: string) => {
    const cached = sizeCache.get(relFile);
    if (cached) return cached;
    const measured = measureFileSizes(Path.join(distDir, relFile));
    sizeCache.set(relFile, measured);
    return measured;
  };

  // 1. Entry index.html direct static graph
  const indexKeys = collectStaticManifestKeys(manifest, "index.html");
  const indexFiles = new Set<string>();
  let indexRaw = 0;
  let indexGzip = 0;
  for (const key of indexKeys) {
    const entry = manifest[key];
    if (!entry || indexFiles.has(entry.file)) continue;
    indexFiles.add(entry.file);
    const sz = getSizes(entry.file);
    indexRaw += sz.rawBytes;
    indexGzip += sz.gzipBytes;
  }

  // 2. Immediate dynamic entry src/main.tsx static graph (synchronous boot graph)
  const mainKey = manifest["index.html"]?.dynamicImports?.[0] ?? "src/main.tsx";
  const bootKeys = collectStaticManifestKeys(manifest, mainKey);
  const bootJsFiles = new Set<string>();
  const bootCssFiles = new Set<string>();
  const bootChunks: ChunkMetrics[] = [];
  let bootJsRaw = 0;
  let bootJsGzip = 0;
  let bootCssRaw = 0;
  let bootCssGzip = 0;

  const bootSrcFiles = new Set<string>();
  const subsystems = new Map<
    string,
    { rawBytes: number; gzipBytes: number; sourceCount: number }
  >();

  for (const key of bootKeys) {
    const entry = manifest[key];
    if (!entry) continue;
    if (!bootJsFiles.has(entry.file)) {
      bootJsFiles.add(entry.file);
      const sz = getSizes(entry.file);
      bootJsRaw += sz.rawBytes;
      bootJsGzip += sz.gzipBytes;
      bootChunks.push({
        key,
        file: entry.file,
        rawBytes: sz.rawBytes,
        gzipBytes: sz.gzipBytes,
        dynamicImportCount: entry.dynamicImports?.length ?? 0,
      });

      const mapPath = Path.join(distDir, `${entry.file}.map`);
      if (Fs.existsSync(mapPath)) {
        const map = JSON.parse(Fs.readFileSync(mapPath, "utf8")) as SourceMapFile;
        const sources = map.sources ?? [];
        const contents = map.sourcesContent ?? [];
        let weightSum = 0;
        const weighted: Array<{ bucket: string; weight: number }> = [];
        for (let i = 0; i < sources.length; i += 1) {
          const src = sources[i]!;
          const norm = src.replaceAll("\\", "/");
          const srcIdx = norm.indexOf("/src/");
          if (srcIdx !== -1) bootSrcFiles.add(norm.slice(srcIdx + "/src/".length));
          const weight = contents[i]?.length ?? 100;
          weightSum += weight;
          weighted.push({ bucket: classifyBundleSource(src), weight });
        }
        if (weightSum > 0) {
          for (const item of weighted) {
            const share = item.weight / weightSum;
            const prev = subsystems.get(item.bucket) ?? {
              rawBytes: 0,
              gzipBytes: 0,
              sourceCount: 0,
            };
            prev.rawBytes += sz.rawBytes * share;
            prev.gzipBytes += sz.gzipBytes * share;
            prev.sourceCount += 1;
            subsystems.set(item.bucket, prev);
          }
        }
      }
    }
    for (const css of entry.css ?? []) {
      if (bootCssFiles.has(css)) continue;
      bootCssFiles.add(css);
      const sz = getSizes(css);
      bootCssRaw += sz.rawBytes;
      bootCssGzip += sz.gzipBytes;
    }
  }

  bootChunks.sort((a, b) => b.rawBytes - a.rawBytes);

  // 3. /_chat component chunk delta above main.tsx
  const chatKey = Object.keys(manifest).find(
    (k) => k === "src/routes/_chat.tsx?tsr-split=component",
  );
  let chatDeltaCount = 0;
  let chatDeltaRaw = 0;
  let chatDeltaGzip = 0;
  if (chatKey) {
    const chatKeys = collectStaticManifestKeys(manifest, chatKey);
    const seen = new Set(bootJsFiles);
    for (const key of chatKeys) {
      const entry = manifest[key];
      if (!entry || seen.has(entry.file)) continue;
      seen.add(entry.file);
      const sz = getSizes(entry.file);
      chatDeltaCount += 1;
      chatDeltaRaw += sz.rawBytes;
      chatDeltaGzip += sz.gzipBytes;
    }
  }

  // 4. Split route chunk inventory
  const splitRoutes: Array<{
    routeKey: string;
    file: string;
    rawBytes: number;
    gzipBytes: number;
  }> = [];
  for (const [key, entry] of Object.entries(manifest)) {
    if (!key.startsWith("src/routes/") || !key.endsWith("?tsr-split=component")) continue;
    const sz = getSizes(entry.file);
    splitRoutes.push({
      routeKey: key,
      file: entry.file,
      rawBytes: sz.rawBytes,
      gzipBytes: sz.gzipBytes,
    });
  }
  splitRoutes.sort((a, b) => b.rawBytes - a.rawBytes);

  // 5. Built t3.ts re-export leakage audit (against .build/t3code's t3.ts if present)
  let t3InBoot = 0;
  let t3OutOfBoot = 0;
  const builtT3Path = Path.join(BUILD_WEB_SRC, "echo", "t3.ts");
  if (Fs.existsSync(builtT3Path)) {
    const t3Text = Fs.readFileSync(builtT3Path, "utf8");
    const specs = new Set<string>();
    for (const match of t3Text.matchAll(
      /export\s+(?!type\b)\{[^}]*\}\s*from\s*["'](~\/[^"']+)["']/gu,
    )) {
      specs.add(match[1]!);
    }
    for (const spec of specs) {
      const base = spec.slice(2);
      const resolved = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
        .map((ext) => base + ext)
        .find((cand) => Fs.existsSync(Path.join(BUILD_WEB_SRC, cand)));
      if (!resolved) continue;
      if (bootSrcFiles.has(resolved)) t3InBoot += 1;
      else t3OutOfBoot += 1;
    }
  }

  const bootSubsystems = [...subsystems.entries()]
    .map(([subsystem, stats]) => ({
      subsystem,
      rawBytes: Math.round(stats.rawBytes),
      gzipBytes: Math.round(stats.gzipBytes),
      sourceCount: stats.sourceCount,
    }))
    .sort((a, b) => b.rawBytes - a.rawBytes);

  return {
    distDir,
    entryIndexJs: {
      chunkCount: indexFiles.size,
      rawBytes: indexRaw,
      gzipBytes: indexGzip,
    },
    mainBootJs: {
      chunkCount: bootJsFiles.size,
      rawBytes: bootJsRaw,
      gzipBytes: bootJsGzip,
      topChunks: bootChunks.slice(0, 12),
    },
    mainBootCss: {
      fileCount: bootCssFiles.size,
      rawBytes: bootCssRaw,
      gzipBytes: bootCssGzip,
    },
    chatRouteDeltaJs: {
      chunkCount: chatDeltaCount,
      rawBytes: chatDeltaRaw,
      gzipBytes: chatDeltaGzip,
    },
    splitRouteChunkCount: splitRoutes.length,
    topSplitRoutes: splitRoutes.slice(0, 12),
    bootSubsystems,
    t3ReexportModulesInBoot: {
      inBoot: t3InBoot,
      outOfBoot: t3OutOfBoot,
    },
  };
}
