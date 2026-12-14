import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Path from "node:path";
import type * as TypeScript from "typescript";
import { BUILD_DIR } from "../../shared/paths.ts";
import { BUILD_WEB_SRC, OVERLAY_WEB_SRC } from "./manifest.ts";

export function loadTypeScript(): typeof TypeScript | null {
  const candidates = [
    Path.join(BUILD_DIR, "package.json"),
    Path.join(BUILD_DIR, "apps", "web", "package.json"),
  ];
  for (const pkgPath of candidates) {
    if (!Fs.existsSync(pkgPath)) continue;
    try {
      return createRequire(pkgPath)("typescript") as typeof TypeScript;
    } catch {
      // try next candidate
    }
  }
  const pnpmDir = Path.join(BUILD_DIR, "node_modules", ".pnpm");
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

/** Keep caches local to each analysis. Overlay files take precedence over the built tree. */
export function createModuleReader(ts: typeof TypeScript, splitRoutes: ReadonlySet<string>) {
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
  return { readSource, resolveRel, parseModule };
}
