import { globSync, readFileSync, readdirSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import type * as TS from "typescript";

// Keep workflow, deployment and contributor instructions on the same command surface.
function checkCommands(root: string, issues: Set<string>) {
  const read = (file: string) => readFileSync(resolve(root, file), "utf8");
  const scriptsFor = (file: string) =>
    (JSON.parse(read(file)) as { scripts: Record<string, string> }).scripts;
  const scripts = scriptsFor("package.json");
  const siteScripts = scriptsFor("site/package.json");
  const files = globSync(
    [
      ".github/workflows/*.yml",
      "deploy/docker/Dockerfile",
      "deploy/windows/*.ps1",
      "CONTRIBUTING.md",
      "README.md",
      "tests/README.md",
      "evals/README.md",
      "deploy/README.md",
      "overlay/README.md",
      "docs/installation.mdx",
      "overlay/web/src/echo/workspaces/ServerGuide.tsx",
      "site/public/screenshots/*.json",
    ],
    { cwd: root },
  );
  const commands = Object.entries(scripts).map(
    ([name, value]) => ["npm run " + name, value] as const,
  );
  for (const [source, text] of [...commands, ...files.map((file) => [file, read(file)] as const)]) {
    for (const [, file] of text.matchAll(
      /\b(?:node|bash)\s+(?:--[\w-]+\s+)*((?:scripts|tests|evals|\.github\/scripts)\/[\w./-]+\.(?:ts|sh))\b/g,
    )) {
      if (!statSync(resolve(root, file!), { throwIfNoEntry: false })?.isFile()) {
        issues.add(source + " calls missing file " + file);
      }
    }
    for (const step of text.split(/^ +-[ ](?:uses|name):/m)) {
      const local = step.includes("working-directory: site") ? siteScripts : scripts;
      for (const [, prefix, name] of step.matchAll(
        /\bnpm (--prefix site )?run (?:--silent )?([\w:-]+)/g,
      )) {
        if (!Object.hasOwn(prefix ? siteScripts : local, name!))
          issues.add(source + " calls unknown npm command " + name);
      }
    }
  }
}

/** Every tool must be checked in the runtime it targets, including standalone entry points. */
export function inspectTooling(ts: typeof TS, root: string, issues: Set<string>) {
  checkCommands(root, issues);
  for (const entry of readdirSync(resolve(root, "scripts"), { withFileTypes: true })) {
    if (!entry.isDirectory()) issues.add("Place scripts/" + entry.name + " in its owning domain");
  }
  const files = new Set<string>();
  const projects = new Map<string, string>();
  for (const config of ["tsconfig.json", "scripts/offline/tsconfig.json"]) {
    const parsed = ts.getParsedCommandLineOfConfigFile(
      resolve(root, config),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (error) => {
          throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
        },
      },
    );
    if (!parsed) throw new Error("Cannot read " + config);
    for (const error of parsed.errors)
      issues.add(config + " " + ts.flattenDiagnosticMessageText(error.messageText, "\n"));
    for (const entry of parsed.fileNames) {
      const file = relative(root, entry).replaceAll("\\", "/");
      if (projects.has(file)) issues.add("Multiple tooling projects include " + file);
      projects.set(file, config);
    }
  }
  for (const dir of ["scripts", "tests", "evals"]) {
    for (const path of readdirSync(resolve(root, dir), { recursive: true, encoding: "utf8" })) {
      const file = dir + "/" + path.replaceAll("\\", "/");
      if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
      if (!file.endsWith(".ts")) issues.add("Use erasable TypeScript for " + file);
      const expected = file.startsWith("scripts/offline/")
        ? "scripts/offline/tsconfig.json"
        : "tsconfig.json";
      if (projects.get(file) !== expected) issues.add(file + " must be checked by " + expected);
      files.add(file);
    }
  }
  return files;
}
