import * as Fs from "node:fs";
import * as Path from "node:path";
import type * as TypeScript from "typescript";
import { BUILD_WEB_SRC, OVERLAY_WEB_SRC, readManifest } from "./manifest.ts";
import { createModuleReader, loadTypeScript } from "./modules.ts";

export interface SourceScenarioReport {
  readonly reachableLocalFiles: number;
  readonly localSourceBytes: number;
  readonly heavyPackages: Readonly<Record<string, readonly string[]>>;
  readonly heavyModules: Readonly<
    Record<string, { readonly reachable: boolean; readonly shortestPath: string | null }>
  >;
}

export interface SourceGraphReport {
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

export const KEY_HEAVY_MODULES = [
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

export const TRACKED_HEAVY_PACKAGES = [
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

export function analyzeSourceGraph(distDir: string): SourceGraphReport | null {
  if (!Fs.existsSync(BUILD_WEB_SRC) || !Fs.existsSync(OVERLAY_WEB_SRC)) return null;
  const ts = loadTypeScript();
  if (!ts) return null;

  // Identify auto-code-split routes from built manifest (or fallback to all src/routes/*.tsx except __root.tsx)
  const splitRoutes = new Set<string>();
  const manifest = readManifest(distDir);
  if (manifest) {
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

  const { readSource, resolveRel, parseModule } = createModuleReader(ts, splitRoutes);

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
