/**
 * Repeatable, strictly read-only static analysis for Echo's web boot & route loading graph.
 *
 * Inspects two complementary views without mutating `.build/t3code` or running builds:
 *   1. Built production bundle graph from `.build/t3code/apps/web/dist/.vite/manifest.json`
 *      and emitted `.js` / `.css` / `.js.map` assets (exact raw & gzip bytes, subsystem
 *      attribution, `/_chat` delta, and `t3.ts` leakage).
 *   2. Live source-level static import graph (`overlay/web/src` overlaid in memory onto
 *      `.build/t3code/apps/web/src`), modeling TanStack Router `autoCodeSplitting` via the
 *      TypeScript AST to compare worst-case opaque-barrel `t3.ts`, symbol-transparent `t3.ts`,
 *      and the pure upstream floor.
 *
 * Usage:
 *   node scripts/performance/bundle.ts [--dist <dir>] [--out <path>] [--json] [--source-only]
 */
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Path from "node:path";
import * as Process from "node:process";
import * as Zlib from "node:zlib";
import type * as TypeScript from "typescript";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..", "..");
const DEFAULT_DIST_DIR = Path.join(REPO_ROOT, ".build", "t3code", "apps", "web", "dist");
const BUILD_WEB_SRC = Path.join(REPO_ROOT, ".build", "t3code", "apps", "web", "src");
const OVERLAY_WEB_SRC = Path.join(REPO_ROOT, "overlay", "web", "src");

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

type ViteManifest = Readonly<Record<string, ViteManifestEntry>>;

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

interface BuiltGraphReport {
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

interface SourceScenarioReport {
  readonly reachableLocalFiles: number;
  readonly localSourceBytes: number;
  readonly heavyPackages: Readonly<Record<string, readonly string[]>>;
  readonly heavyModules: Readonly<
    Record<string, { readonly reachable: boolean; readonly shortestPath: string | null }>
  >;
}

interface SourceGraphReport {
  readonly splitRouteCount: number;
  readonly opaqueBarrel: SourceScenarioReport;
  readonly symbolTransparent: SourceScenarioReport;
  readonly pureUpstream: SourceScenarioReport;
  readonly facadeAudit: {
    readonly t3StaticLocalReexportModules: number;
    readonly t3LazyBoundaryCount: number;
    readonly t3DeadModules: readonly string[];
    readonly echoRouteViewStaticViews: readonly string[];
  };
}

export interface BundleAnalysisReport {
  readonly schemaVersion: 1;
  readonly benchmark: "web-boot-graph";
  readonly timestamp: string;
  readonly built: BuiltGraphReport | null;
  readonly source: SourceGraphReport | null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatMB(bytes: number): string {
  return `${round2(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatKB(bytes: number): string {
  return `${round2(bytes / 1024).toFixed(1)} KB`;
}

function loadTypeScript(): typeof TypeScript | null {
  const candidates = [
    Path.join(REPO_ROOT, ".build", "t3code", "package.json"),
    Path.join(REPO_ROOT, ".build", "t3code", "apps", "web", "package.json"),
  ];
  for (const pkgPath of candidates) {
    if (!Fs.existsSync(pkgPath)) continue;
    try {
      return createRequire(pkgPath)("typescript") as typeof TypeScript;
    } catch {
      // try next candidate
    }
  }
  const pnpmDir = Path.join(REPO_ROOT, ".build", "t3code", "node_modules", ".pnpm");
  if (Fs.existsSync(pnpmDir)) {
    const tsDir = Fs.readdirSync(pnpmDir).find((entry: string) => entry.startsWith("typescript@"));
    if (tsDir) {
      const modPath = Path.join(pnpmDir, tsDir, "node_modules", "typescript");
      try {
        return createRequire(import.meta.url)(modPath) as typeof TypeScript;
      } catch {
        return null;
      }
    }
  }
  return null;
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

function analyzeBuiltDist(distDir: string): BuiltGraphReport | null {
  const manifestPath = Path.join(distDir, ".vite", "manifest.json");
  if (!Fs.existsSync(manifestPath)) return null;
  const manifest = JSON.parse(Fs.readFileSync(manifestPath, "utf8")) as ViteManifest;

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

interface ParsedEdge {
  readonly spec: string;
  readonly symbols:
    | readonly { readonly imported: string; readonly local: string }[]
    | "*"
    | "side-effect";
}

interface ParsedReexport {
  readonly spec: string;
  readonly symbols: readonly { readonly imported: string; readonly exported: string }[] | "*";
}

const KEY_HEAVY_MODULES = [
  "components/ChatView.tsx",
  "components/ThreadRouteView.tsx",
  "components/ChatMarkdown.tsx",
  "components/diffs/StyledDiffCodeView.tsx",
  "lib/lucideIconByName.ts",
  "components/ui/calendar.tsx",
  "components/settings/ConnectionsSettings.tsx",
  "components/settings/SettingsPanels.tsx",
  "components/settings/ProjectSettingsPanel.tsx",
  "echo/orbit/OrbitView.tsx",
  "echo/boards/BoardView.tsx",
  "echo/actions/ActionView.tsx",
  "echo/goals/GoalView.tsx",
  "echo/orchestrator/OrchestratorView.tsx",
] as const;

const TRACKED_HEAVY_PACKAGES = [
  "@tiptap/",
  "@daypicker/",
  "@pierre/diffs",
  "@pierre/words",
  "@clerk/",
  "@legendapp/",
] as const;

const ECHO_VIEW_FILES = new Set([
  "echo/orbit/OrbitView.tsx",
  "echo/boards/BoardView.tsx",
  "echo/actions/ActionView.tsx",
  "echo/goals/GoalView.tsx",
  "echo/orchestrator/OrchestratorView.tsx",
]);

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!Fs.existsSync(dir)) return out;
  for (const entry of Fs.readdirSync(dir, { withFileTypes: true })) {
    const full = Path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, out);
    else if (/\.(?:ts|tsx)$/u.test(entry.name)) out.push(full);
  }
  return out;
}

function analyzeSourceGraph(distDir: string): SourceGraphReport | null {
  if (!Fs.existsSync(BUILD_WEB_SRC) || !Fs.existsSync(OVERLAY_WEB_SRC)) return null;
  const ts = loadTypeScript();
  if (!ts) return null;

  // Identify auto-code-split routes from built manifest (or fallback to all src/routes/*.tsx except __root.tsx)
  const splitRoutes = new Set<string>();
  const manifestPath = Path.join(distDir, ".vite", "manifest.json");
  if (Fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(Fs.readFileSync(manifestPath, "utf8")) as ViteManifest;
    for (const key of Object.keys(manifest)) {
      const match = /^src\/(routes\/.+?\.tsx)\?tsr-split=component$/u.exec(key);
      if (match?.[1]) splitRoutes.add(match[1]);
    }
  } else {
    for (const rootDir of [BUILD_WEB_SRC, OVERLAY_WEB_SRC]) {
      const routesDir = Path.join(rootDir, "routes");
      if (!Fs.existsSync(routesDir)) continue;
      for (const entry of Fs.readdirSync(routesDir)) {
        if (entry.endsWith(".tsx") && entry !== "__root.tsx") {
          splitRoutes.add(`routes/${entry}`);
        }
      }
    }
  }

  const sourceCache = new Map<string, string | null>();
  const readSource = (relPath: string): string | null => {
    if (sourceCache.has(relPath)) return sourceCache.get(relPath)!;
    const ov = Path.join(OVERLAY_WEB_SRC, relPath);
    let content: string | null = null;
    if (Fs.existsSync(ov) && Fs.statSync(ov).isFile()) {
      content = Fs.readFileSync(ov, "utf8");
    } else {
      const bd = Path.join(BUILD_WEB_SRC, relPath);
      if (Fs.existsSync(bd) && Fs.statSync(bd).isFile()) {
        content = Fs.readFileSync(bd, "utf8");
      }
    }
    sourceCache.set(relPath, content);
    return content;
  };

  const resolveCache = new Map<string, string | null>();
  const resolveRel = (fromRel: string, spec: string): string | null => {
    const key = `${fromRel}|${spec}`;
    if (resolveCache.has(key)) return resolveCache.get(key)!;
    let base: string;
    if (spec.startsWith("~/")) {
      base = spec.slice(2);
    } else if (spec.startsWith("./") || spec.startsWith("../")) {
      base = Path.posix.normalize(Path.posix.join(Path.posix.dirname(fromRel), spec));
    } else {
      resolveCache.set(key, null);
      return null;
    }
    for (const ext of ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js"]) {
      const cand = base + ext;
      if (
        (Fs.existsSync(Path.join(OVERLAY_WEB_SRC, cand)) &&
          Fs.statSync(Path.join(OVERLAY_WEB_SRC, cand)).isFile()) ||
        (Fs.existsSync(Path.join(BUILD_WEB_SRC, cand)) &&
          Fs.statSync(Path.join(BUILD_WEB_SRC, cand)).isFile())
      ) {
        resolveCache.set(key, cand);
        return cand;
      }
    }
    resolveCache.set(key, null);
    return null;
  };

  const parsedCache = new Map<
    string,
    { readonly imports: readonly ParsedEdge[]; readonly reexports: readonly ParsedReexport[] }
  >();
  const parseModule = (relPath: string) => {
    const cached = parsedCache.get(relPath);
    if (cached) return cached;
    const text = readSource(relPath);
    if (!text) {
      const empty = { imports: [], reexports: [] };
      parsedCache.set(relPath, empty);
      return empty;
    }
    const sf = ts.createSourceFile(
      relPath,
      text,
      ts.ScriptTarget.Latest,
      true,
      relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    let allowedLocals: Set<string> | null = null;
    if (splitRoutes.has(relPath)) {
      const topDecls = new Map<string, TypeScript.Node>();
      let routeOptionsObj: TypeScript.ObjectLiteralExpression | null = null;
      for (const stmt of sf.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.name) {
          topDecls.set(stmt.name.text, stmt);
        } else if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (ts.isIdentifier(decl.name)) {
              topDecls.set(decl.name.text, decl.initializer ?? decl);
              if (
                decl.name.text === "Route" &&
                decl.initializer &&
                ts.isCallExpression(decl.initializer)
              ) {
                const arg0 = decl.initializer.arguments[0];
                if (arg0 && ts.isObjectLiteralExpression(arg0)) routeOptionsObj = arg0;
              }
            }
          }
        }
      }
      const referenced = new Set<string>();
      const visitedDecls = new Set<string>();
      const collectIds = (node: TypeScript.Node | undefined): void => {
        if (!node) return;
        if (ts.isIdentifier(node)) {
          const name = node.text;
          referenced.add(name);
          if (topDecls.has(name) && !visitedDecls.has(name)) {
            visitedDecls.add(name);
            collectIds(topDecls.get(name));
          }
        }
        ts.forEachChild(node, collectIds);
      };
      if (routeOptionsObj) {
        for (const prop of routeOptionsObj.properties) {
          const propName = prop.name && ts.isIdentifier(prop.name) ? prop.name.text : null;
          if (
            propName &&
            (propName === "component" ||
              propName === "errorComponent" ||
              propName === "pendingComponent" ||
              propName === "notFoundComponent")
          ) {
            continue;
          }
          collectIds(prop);
        }
      }
      allowedLocals = referenced;
    }

    const imports: ParsedEdge[] = [];
    const reexports: ParsedReexport[] = [];
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        const clause = stmt.importClause;
        if (!clause) {
          if (!allowedLocals) imports.push({ spec, symbols: "side-effect" });
          continue;
        }
        if (clause.isTypeOnly) continue;
        const syms: Array<{ imported: string; local: string }> = [];
        if (clause.name && (!allowedLocals || allowedLocals.has(clause.name.text))) {
          syms.push({ imported: "default", local: clause.name.text });
        }
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            if (!allowedLocals || allowedLocals.has(clause.namedBindings.name.text)) {
              imports.push({ spec, symbols: "*" });
            }
          } else if (ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) {
              if (el.isTypeOnly) continue;
              const local = el.name.text;
              const imported = el.propertyName ? el.propertyName.text : local;
              if (!allowedLocals || allowedLocals.has(local)) {
                syms.push({ imported, local });
              }
            }
          }
        }
        if (syms.length > 0) imports.push({ spec, symbols: syms });
      } else if (
        ts.isExportDeclaration(stmt) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        if (stmt.isTypeOnly) continue;
        const spec = stmt.moduleSpecifier.text;
        if (!stmt.exportClause) {
          reexports.push({ spec, symbols: "*" });
        } else if (ts.isNamedExports(stmt.exportClause)) {
          const syms: Array<{ imported: string; exported: string }> = [];
          for (const el of stmt.exportClause.elements) {
            if (el.isTypeOnly) continue;
            const exported = el.name.text;
            const imported = el.propertyName ? el.propertyName.text : exported;
            syms.push({ imported, exported });
          }
          if (syms.length > 0) reexports.push({ spec, symbols: syms });
        }
      }
    }
    const result = { imports, reexports };
    parsedCache.set(relPath, result);
    return result;
  };

  // Build t3.ts symbol-level re-export map
  const t3Mod = parseModule("echo/t3.ts");
  const t3Reexports = new Map<string, string>();
  const t3LocalImports = new Map<string, string>();
  for (const imp of t3Mod.imports) {
    const resolved = resolveRel("echo/t3.ts", imp.spec);
    if (resolved && Array.isArray(imp.symbols)) {
      for (const s of imp.symbols) t3LocalImports.set(s.local, resolved);
    }
  }
  for (const re of t3Mod.reexports) {
    const resolved = resolveRel("echo/t3.ts", re.spec);
    if (resolved && Array.isArray(re.symbols)) {
      for (const s of re.symbols) t3Reexports.set(s.exported, resolved);
    }
  }

  const traceScenario = (opts: {
    readonly skipEcho?: boolean;
    readonly opaqueT3?: boolean;
  }): SourceScenarioReport => {
    const visited = new Set<string>();
    const adj = new Map<string, Array<{ to: string; via: string }>>();
    const pkgImporters = new Map<string, Set<string>>();
    const queue = ["main.tsx"];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const mod = parseModule(cur);
      const edges: Array<{ to: string; via: string }> = [];

      for (const imp of mod.imports) {
        if (!imp.spec.startsWith(".") && !imp.spec.startsWith("~/")) {
          const set = pkgImporters.get(imp.spec) ?? new Set<string>();
          set.add(cur);
          pkgImporters.set(imp.spec, set);
          continue;
        }
        const target = resolveRel(cur, imp.spec);
        if (!target) continue;
        if (opts.skipEcho && target.startsWith("echo/")) continue;

        if (!opts.opaqueT3 && target === "echo/t3.ts" && Array.isArray(imp.symbols)) {
          for (const sym of imp.symbols) {
            const mapped = t3Reexports.get(sym.imported) ?? t3LocalImports.get(sym.imported);
            if (mapped) {
              edges.push({ to: mapped, via: `t3.${sym.imported}` });
              if (!visited.has(mapped)) queue.push(mapped);
            }
          }
        } else {
          const via =
            typeof imp.symbols === "string"
              ? imp.symbols
              : imp.symbols.map((s) => s.imported).join(",");
          edges.push({ to: target, via });
          if (!visited.has(target)) queue.push(target);
        }
      }

      for (const re of mod.reexports) {
        if (!re.spec.startsWith(".") && !re.spec.startsWith("~/")) {
          const set = pkgImporters.get(re.spec) ?? new Set<string>();
          set.add(cur);
          pkgImporters.set(re.spec, set);
          continue;
        }
        const target = resolveRel(cur, re.spec);
        if (!target) continue;
        if (opts.skipEcho && target.startsWith("echo/")) continue;
        const via =
          typeof re.symbols === "string" ? re.symbols : re.symbols.map((s) => s.exported).join(",");
        edges.push({ to: target, via });
        if (!visited.has(target)) queue.push(target);
      }

      adj.set(cur, edges);
    }

    let localSourceBytes = 0;
    for (const file of visited) {
      const content = readSource(file);
      if (content) localSourceBytes += Buffer.byteLength(content, "utf8");
    }

    const shortestPath = (target: string): string | null => {
      if (!visited.has(target)) return null;
      const q: Array<Array<{ node: string; via: string }>> = [[{ node: "main.tsx", via: "" }]];
      const seen = new Set<string>(["main.tsx"]);
      while (q.length > 0) {
        const curPath = q.shift()!;
        const last = curPath[curPath.length - 1]!.node;
        if (last === target) {
          return curPath
            .map((step) => (step.via ? `-[${step.via.slice(0, 32)}]-> ${step.node}` : step.node))
            .join(" ");
        }
        for (const edge of adj.get(last) ?? []) {
          if (!seen.has(edge.to)) {
            seen.add(edge.to);
            q.push([...curPath, { node: edge.to, via: edge.via }]);
          }
        }
      }
      return null;
    };

    const heavyPackages: Record<string, readonly string[]> = {};
    for (const prefix of TRACKED_HEAVY_PACKAGES) {
      const hits: string[] = [];
      for (const [spec, files] of pkgImporters.entries()) {
        if (spec.startsWith(prefix)) {
          for (const file of files) hits.push(`${file} (${spec})`);
        }
      }
      heavyPackages[prefix] = hits.sort();
    }

    const heavyModules: Record<
      string,
      { readonly reachable: boolean; readonly shortestPath: string | null }
    > = {};
    for (const target of KEY_HEAVY_MODULES) {
      heavyModules[target] = {
        reachable: visited.has(target),
        shortestPath: shortestPath(target),
      };
    }

    return {
      reachableLocalFiles: visited.size,
      localSourceBytes,
      heavyPackages,
      heavyModules,
    };
  };

  // Facade & EchoRouteView audit on live overlay/web/src
  const t3OverlayPath = Path.join(OVERLAY_WEB_SRC, "echo", "t3.ts");
  const t3Text = Fs.readFileSync(t3OverlayPath, "utf8");
  const t3Sf = ts.createSourceFile("t3.ts", t3Text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const t3ModuleExports = new Map<string, Set<string>>();
  let t3LazyBoundaryCount = 0;
  for (const stmt of t3Sf.statements) {
    if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      const set = t3ModuleExports.get(spec) ?? new Set<string>();
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) set.add(el.name.text);
      }
      t3ModuleExports.set(spec, set);
    } else if (
      ts.isVariableStatement(stmt) &&
      stmt.modifiers?.some((m: TypeScript.ModifierLike) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          decl.initializer &&
          ts.isCallExpression(decl.initializer) &&
          ts.isIdentifier(decl.initializer.expression) &&
          (decl.initializer.expression.text === "createLazyBoundary" ||
            decl.initializer.expression.text === "lazy")
        ) {
          t3LazyBoundaryCount += 1;
        }
      }
    }
  }

  const usedT3Symbols = new Set<string>();
  for (const file of walkTsFiles(OVERLAY_WEB_SRC)) {
    if (file === t3OverlayPath) continue;
    const text = Fs.readFileSync(file, "utf8");
    if (!text.includes("/t3")) continue;
    const sf = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const spec = stmt.moduleSpecifier.text;
      if (!spec.endsWith("/t3")) continue;
      if (Path.resolve(Path.dirname(file), `${spec}.ts`) !== t3OverlayPath) continue;
      const nb = stmt.importClause?.namedBindings;
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          usedT3Symbols.add(el.propertyName ? el.propertyName.text : el.name.text);
        }
      }
    }
  }

  const t3DeadModules: string[] = [];
  for (const [spec, syms] of t3ModuleExports.entries()) {
    if (syms.size > 0 && ![...syms].some((sym) => usedT3Symbols.has(sym))) {
      t3DeadModules.push(spec);
    }
  }
  t3DeadModules.sort();

  const t3StaticLocalReexportModules = new Set(
    t3Mod.reexports
      .map((re) => resolveRel("echo/t3.ts", re.spec))
      .filter((rel): rel is string => rel !== null),
  ).size;

  const echoRouteViewMod = parseModule("echo/routes/EchoRouteView.tsx");
  const echoRouteViewStaticViews = echoRouteViewMod.imports
    .map((imp) => resolveRel("echo/routes/EchoRouteView.tsx", imp.spec))
    .filter((rel): rel is string => rel !== null && ECHO_VIEW_FILES.has(rel))
    .sort();

  return {
    splitRouteCount: splitRoutes.size,
    opaqueBarrel: traceScenario({ opaqueT3: true }),
    symbolTransparent: traceScenario({ opaqueT3: false }),
    pureUpstream: traceScenario({ skipEcho: true }),
    facadeAudit: {
      t3StaticLocalReexportModules,
      t3LazyBoundaryCount,
      t3DeadModules,
      echoRouteViewStaticViews,
    },
  };
}

function printHumanReport(report: BundleAnalysisReport): void {
  console.log("=== Echo Web Boot & Route Static Analysis ===");
  if (report.built) {
    const b = report.built;
    console.log(`\n[Built Production Graph] ${b.distDir}`);
    console.log(
      `  index.html entry JS:       ${formatKB(b.entryIndexJs.rawBytes).padStart(9)} raw | ${formatKB(b.entryIndexJs.gzipBytes).padStart(9)} gz (${b.entryIndexJs.chunkCount} chunks)`,
    );
    console.log(
      `  main.tsx sync boot JS:     ${formatMB(b.mainBootJs.rawBytes).padStart(9)} raw | ${formatMB(b.mainBootJs.gzipBytes).padStart(9)} gz (${b.mainBootJs.chunkCount} chunks)`,
    );
    console.log(
      `  main.tsx sync boot CSS:    ${formatKB(b.mainBootCss.rawBytes).padStart(9)} raw | ${formatKB(b.mainBootCss.gzipBytes).padStart(9)} gz (${b.mainBootCss.fileCount} files)`,
    );
    console.log(
      `  /_chat route delta JS:     ${formatKB(b.chatRouteDeltaJs.rawBytes).padStart(9)} raw | ${formatKB(b.chatRouteDeltaJs.gzipBytes).padStart(9)} gz (${b.chatRouteDeltaJs.chunkCount} extra chunks)`,
    );
    console.log(
      `  built t3.ts leakage:       ${b.t3ReexportModulesInBoot.inBoot} in boot / ${b.t3ReexportModulesInBoot.outOfBoot} out of boot`,
    );

    console.log("\n  Top synchronous boot JS chunks:");
    for (const chunk of b.mainBootJs.topChunks.slice(0, 8)) {
      console.log(
        `    ${formatKB(chunk.rawBytes).padStart(10)} raw | ${formatKB(chunk.gzipBytes).padStart(9)} gz | ${chunk.file}`,
      );
    }

    console.log("\n  Boot JS subsystem attribution (sourcemap-weighted):");
    for (const sub of b.bootSubsystems.slice(0, 14)) {
      console.log(
        `    ${formatKB(sub.rawBytes).padStart(10)} raw | ${formatKB(sub.gzipBytes).padStart(9)} gz | ${String(sub.sourceCount).padStart(4)} src | ${sub.subsystem}`,
      );
    }
  } else {
    console.log("\n[Built Production Graph] Skipped (dist manifest missing or --source-only).");
  }

  if (report.source) {
    const s = report.source;
    console.log(
      `\n[Live Source Static Boot Graph] (${s.splitRouteCount} TanStack auto-split routes)`,
    );
    const rows: Array<[string, SourceScenarioReport]> = [
      ["Opaque t3.ts (Rolldown worst-case)", s.opaqueBarrel],
      ["Symbol-transparent t3.ts", s.symbolTransparent],
      ["Pure upstream floor (0 echo/*)", s.pureUpstream],
    ];
    for (const [label, sc] of rows) {
      console.log(
        `  ${label.padEnd(36)} ${String(sc.reachableLocalFiles).padStart(4)} files | ${formatMB(sc.localSourceBytes).padStart(8)} local src`,
      );
    }

    console.log("\n  Heavy module reachability (opaque t3.ts / symbol-transparent t3.ts):");
    for (const mod of KEY_HEAVY_MODULES) {
      const op = s.opaqueBarrel.heavyModules[mod]!;
      const sy = s.symbolTransparent.heavyModules[mod]!;
      const status = `${op.reachable ? "IN " : "OUT"} / ${sy.reachable ? "IN " : "OUT"}`;
      console.log(`    [${status}] ${mod}`);
      if (op.reachable && op.shortestPath) {
        console.log(`            path: ${op.shortestPath}`);
      }
    }

    console.log("\n  Heavy npm packages reachable in opaque t3.ts boot:");
    for (const pkg of TRACKED_HEAVY_PACKAGES) {
      const hits = s.opaqueBarrel.heavyPackages[pkg] ?? [];
      console.log(
        `    ${pkg.padEnd(16)} ${hits.length === 0 ? "NONE" : `${hits.length} (${hits.slice(0, 2).join(", ")})`}`,
      );
    }

    console.log("\n  Overlay facade & route coupling audit:");
    console.log(
      `    t3.ts static ~/ re-export modules: ${s.facadeAudit.t3StaticLocalReexportModules}`,
    );
    console.log(`    t3.ts lazy UI boundaries:          ${s.facadeAudit.t3LazyBoundaryCount}`);
    console.log(`    t3.ts dead re-export modules:      ${s.facadeAudit.t3DeadModules.length}`);
    console.log(
      `    EchoRouteView static view imports: ${s.facadeAudit.echoRouteViewStaticViews.length === 0 ? "NONE" : s.facadeAudit.echoRouteViewStaticViews.join(", ")}`,
    );
  }
}

function parseCli(argv: readonly string[]): {
  readonly distDir: string;
  readonly outPath: string | null;
  readonly json: boolean;
  readonly sourceOnly: boolean;
} {
  let distDir = DEFAULT_DIST_DIR;
  let outPath: string | null = null;
  let json = false;
  let sourceOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--dist" && argv[i + 1]) {
      distDir = Path.resolve(argv[++i]!);
    } else if (arg === "--out" && argv[i + 1]) {
      outPath = Path.resolve(argv[++i]!);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--source-only") {
      sourceOnly = true;
    }
  }
  return { distDir, outPath, json, sourceOnly };
}

function main(): void {
  const args = parseCli(Process.argv.slice(2));
  const report: BundleAnalysisReport = {
    schemaVersion: 1,
    benchmark: "web-boot-graph",
    timestamp: new Date().toISOString(),
    built: args.sourceOnly ? null : analyzeBuiltDist(args.distDir),
    source: analyzeSourceGraph(args.distDir),
  };

  if (args.outPath) {
    Fs.mkdirSync(Path.dirname(args.outPath), { recursive: true });
    Fs.writeFileSync(args.outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanReport(report);
  }
}

if (Process.argv[1] && Path.resolve(Process.argv[1]) === Path.resolve(import.meta.filename)) {
  main();
}
