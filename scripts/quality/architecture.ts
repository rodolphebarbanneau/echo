/** Run after overlay:apply and dependency installation. Inspect sources, never execute them. */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { resolve, posix as path } from "node:path";
import type * as TS from "typescript";
import type { OverlayManifest } from "../overlay/inventory.ts";
import { inspectTooling } from "./tooling.ts";

import { REPO_ROOT as root } from "../shared/paths.ts";
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const manifest: OverlayManifest = JSON.parse(read("overlay/manifest.json"));
const build = resolve(root, manifest.buildDir);
// pnpm hoists TypeScript into its private virtual store, not necessarily the workspace root.
const ts: typeof TS = createRequire(resolve(build, "node_modules/.pnpm/graph.cjs"))("typescript");
const issues = new Set<string>();
const layers = new Map([
  ["@echo/contracts", []],
  ["@echo/client", ["@echo/contracts"]],
  ["@echo/widget-sdk", ["@echo/contracts"]],
  ["@echo/server", ["@echo/contracts", "@echo/widget-sdk"]],
]);
const packages = new Map<
  string,
  {
    name: string;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  }
>();
const api = new Map<string, string>();
const sources = new Map<string, TS.SourceFile>();
const original = new Map<string, string>();
const consumers = new Set<string>();
const roots = new Set<string>();
const publicFiles = new Set<string>();
const testFile = /\.(?:test|spec)\.[jt]sx?$/;
const testSupport = /\.(?:test|spec|fixture)\.[jt]sx?$/;
const sourceFile = /\.[cm]?[jt]sx?$/;
const owner = (file: string) => file.split("/").slice(0, 2).join("/");

function add(file: string, source: string, consumer = false) {
  if (!sourceFile.test(file)) return;
  const text = read(source);
  sources.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  original.set(file, source);
  if (consumer) consumers.add(file);
  if (consumer || testFile.test(file)) roots.add(file);
}

// Use workspace paths for resolution, but read Echo files from their source of truth.
for (const { from, to } of manifest.copies) {
  if (from.startsWith("packages/")) {
    const pkg = JSON.parse(read(from + "/package.json"));
    packages.set(to, pkg);
    const allowed = layers.get(pkg.name);
    if (!allowed) throw new Error("Missing package layer for " + pkg.name);
    for (const dep of Object.keys(pkg.dependencies)) {
      if (dep.startsWith("@echo/") && !allowed.includes(dep))
        issues.add(pkg.name + " cannot depend on " + dep);
    }
    for (const [key, pair] of Object.entries<{ types: string; import: string }>(pkg.exports)) {
      const spec = pkg.name + key.slice(1);
      if (
        pair.types !== pair.import ||
        !pair.import?.startsWith("./src/") ||
        !path.join(to, pair.import).startsWith(to + "/src/")
      ) {
        throw new Error("Expected matching TypeScript source and import targets for " + spec);
      }
      api.set(spec, path.join(to, pair.import));
      publicFiles.add(path.join(to, pair.import));
    }
    for (const bin of Object.values<string>(pkg.bin ?? {})) roots.add(path.join(to, bin));
  }
  if (statSync(resolve(root, from)).isDirectory()) {
    const dir = packages.has(to) ? "src" : "";
    for (const entry of readdirSync(resolve(root, from, dir), {
      recursive: true,
      encoding: "utf8",
    })) {
      const file = path.join(to, dir, entry.replaceAll("\\", "/"));
      if (!sourceFile.test(file)) continue;
      add(file, path.join(from, dir, entry.replaceAll("\\", "/")));
      // TanStack discovers route modules by filename during the web build.
      if (file.startsWith("apps/web/src/routes/")) publicFiles.add(file);
    }
  } else if (sourceFile.test(to)) {
    add(to, from);
    publicFiles.add(to); // Replacements implement modules owned by the native apps.
  }
}
for (const file of publicFiles) roots.add(file);
for (const file of roots) if (!sources.has(file)) issues.add("Missing entry point " + file);

// Native callers come from the applied patches. Repository tools also import individual modules.
for (const patch of manifest.patches) {
  for (const [, file] of read(patch).matchAll(/^\+\+\+ b\/(.+?)\r?$/gm)) {
    if (!sources.has(file!)) add(file!, resolve(build, file!), true);
  }
}
const tooling = inspectTooling(ts, root, issues);
for (const file of tooling) add(file, file, true);
// Only repository scripts see packages/contracts as Echo. In native code that path belongs to T3.
const aliases = new Map([...original].map(([file, source]) => [source, file]));
const used = new Map<string, Set<string>>();
const dependencies = new Map<string, Set<string>>();
const resolved = new Map<string, Map<string, string>>();

function record(map: Map<string, Set<string>>, file: string, value: string) {
  if (!map.has(file)) map.set(file, new Set());
  map.get(file)!.add(value);
}

function inspect(file: string, spec: string, node: TS.Node) {
  const app = owner(file);
  const pkg = packages.get(app);
  const dep = spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");
  const problem = (reason: string) => issues.add(original.get(file) + " " + reason + " " + spec);
  const local = spec.startsWith(".") || spec.startsWith("~/");
  if (!local && !isBuiltin(spec)) {
    if (!testSupport.test(file)) record(dependencies, app, dep);
    if (
      pkg &&
      !(dep in pkg.dependencies) &&
      !(testSupport.test(file) && dep in pkg.devDependencies)
    ) {
      problem("undeclared dependency");
    }
    if (
      app.startsWith("apps/") &&
      dep.startsWith("@echo/") &&
      !(dep in manifest.packageDependencies[app + "/package.json"]!)
    ) {
      problem("missing app dependency");
    }
  }
  if (
    file.startsWith("apps/web/src/") ||
    pkg?.name === "@echo/client" ||
    pkg?.name === "@echo/contracts"
  ) {
    if (
      dep === "@echo/server" ||
      dep === "@t3tools/server" ||
      (isBuiltin(spec) && !testFile.test(file))
    ) {
      problem("server dependency in browser code");
    }
  }
  let target = api.get(spec);
  if (dep.startsWith("@echo/") && !target) problem("unknown package export");
  if (local) {
    const pathName = spec.startsWith("~/")
      ? path.join(app, "src", spec.slice(2))
      : path.join(path.dirname(file), spec);
    const repositoryScript = tooling.has(file);
    if (repositoryScript && file.startsWith("scripts/") && pathName.startsWith("tests/")) {
      problem("tool depends on a test suite");
    }
    const prefix = manifest.buildDir + "/";
    const name = pathName.startsWith(prefix) ? pathName.slice(prefix.length) : pathName;
    if (
      file.startsWith("apps/web/src/echo/") &&
      file !== "apps/web/src/echo/t3.ts" &&
      // Exercise the real control sizes and hit targets in Chromium.
      !(file.endsWith(".browser.test.tsx") && name === "apps/web/src/index.css") &&
      name.startsWith("apps/web/src/") &&
      !name.startsWith("apps/web/src/echo/")
    ) {
      problem("import native web modules through echo/t3.ts");
    }
    if (!consumers.has(file) && owner(name) !== app) problem("cross-package relative import");
    const candidates = [name, name + ".ts", name + ".tsx", name + "/index.ts", name + "/index.tsx"];
    target = candidates
      .map((key) => (repositoryScript && name === pathName ? (aliases.get(key) ?? key) : key))
      .find((key) => sources.has(key));
    const owned =
      packages.has(owner(name)) ||
      name.startsWith(app + "/src/echo/") ||
      (repositoryScript && /^(packages|overlay|scripts|tests|evals)\//.test(pathName));
    if (
      !target &&
      ((owned && !/\.(css|json)$/.test(name)) ||
        (!consumers.has(file) && !candidates.some((key) => existsSync(resolve(build, key)))))
    ) {
      problem("unresolved import");
    }
  }
  if (!target) return;
  resolved.get(file)!.set(spec, target);
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
  if (clause?.name) record(used, target, "default");
  const bindings = ts.isExportDeclaration(node) ? node.exportClause : clause?.namedBindings;
  if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
    for (const item of bindings.elements)
      record(used, target, (item.propertyName ?? item.name).text);
  } else if (bindings || !ts.isImportDeclaration(node)) {
    // Namespace consumers, dynamic imports and star re-exports may use any member.
    record(used, target, "*");
  }
}

for (const [file, source] of sources) {
  resolved.set(file, new Map());
  function visit(node: TS.Node) {
    const value =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isExternalModuleReference(node)
          ? node.expression
          : ts.isCallExpression(node) &&
              (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
                (ts.isIdentifier(node.expression) && node.expression.text === "require"))
            ? node.arguments[0]
            : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
              ? node.argument.literal
              : undefined;
    if (value && ts.isStringLiteralLike(value)) inspect(file, value.text, node);
    ts.forEachChild(node, visit);
  }
  visit(source);
}
for (const [app, pkg] of packages) {
  for (const dep of Object.keys(pkg.dependencies)) {
    if (!dependencies.get(app)?.has(dep)) issues.add(pkg.name + " unused dependency " + dep);
  }
}
for (const [file, injected] of Object.entries(manifest.packageDependencies)) {
  for (const dep of Object.keys(injected)) {
    if (!dependencies.get(owner(file))?.has(dep))
      issues.add(file + " unused overlay dependency " + dep);
  }
}
// Set iteration also visits newly reached files. Orphan cycles cannot keep themselves alive.
for (const file of roots) for (const next of resolved.get(file)?.values() ?? []) roots.add(next);

// Bind only the local graph. Full third-party types and application diagnostics belong to npm run tc.
const options: TS.CompilerOptions = {
  noLib: true,
  types: [],
  allowJs: true,
  noEmit: true,
  noUnusedLocals: true,
  allowUnreachableCode: false,
  jsx: ts.JsxEmit.ReactJSX,
  module: ts.ModuleKind.Preserve,
};
const host = ts.createCompilerHost(options);
host.getCurrentDirectory = () => "/";
host.getSourceFile = (file) => sources.get(file);
host.resolveModuleNames = (names, file) =>
  names.map((name) => {
    const target = resolved.get(file.slice(1))?.get(name);
    return target ? { resolvedFileName: target } : undefined;
  });
const program = ts.createProgram([...sources.keys()], options, host);
const checker = program.getTypeChecker();
for (const [file, source] of sources) {
  if (consumers.has(file)) continue;
  const name = original.get(file)!;
  if (!roots.has(file)) {
    issues.add(name + " unreachable file");
    continue;
  }
  const module = checker.getSymbolAtLocation(source);
  const reads = used.get(file);
  const members = module ? checker.getExportsOfModule(module) : [];
  for (const binding of reads ?? []) {
    if (binding !== "*" && !members.some((item) => item.name === binding)) {
      issues.add(name + " missing export " + binding);
    }
  }
  if (module && !publicFiles.has(file) && !reads?.has("*")) {
    // A symbol used in its own module can be made private but is not dead code.
    const unused = new Set(members.map((symbol) => symbol.name).filter((key) => !reads?.has(key)));
    function findLocalUses(node: TS.Node) {
      if (
        ts.isIdentifier(node) &&
        unused.has(node.text) &&
        ((node.parent as TS.NamedDeclaration).name !== node ||
          ts.isShorthandPropertyAssignment(node.parent))
      ) {
        unused.delete(node.text);
      }
      if (unused.size) ts.forEachChild(node, findLocalUses);
    }
    findLocalUses(source);
    for (const symbol of unused) issues.add(name + " unused export " + symbol);
  }
  for (const error of program.getSemanticDiagnostics(source)) {
    // Unused bindings, unreachable code and named imports missing from a local module.
    if (![6133, 6192, 6196, 6198, 6199, 7027, 2305, 2459, 2613, 2614, 2724].includes(error.code))
      continue;
    const line = source.getLineAndCharacterOfPosition(error.start ?? 0).line + 1;
    issues.add(name + ":" + line + " " + ts.flattenDiagnosticMessageText(error.messageText, " "));
  }
}
if (issues.size) {
  console.error([...issues].sort().join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    "Checked " +
      (sources.size - consumers.size) +
      " Echo modules and " +
      api.size +
      " package entry points.",
  );
}
