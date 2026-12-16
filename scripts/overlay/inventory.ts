import * as Fs from "node:fs";
import * as Path from "node:path";
import { execFileSync } from "node:child_process";

export const PATCH_LIMITS = { files: 20, changedLines: 1912 } as const;

type CopySpec = { from: string; to: string };
export interface OverlayManifest {
  upstreamPin: string;
  upstreamCommit: string;
  buildDir: string;
  copies: readonly CopySpec[];
  patches: readonly string[];
  packageDependencies: Record<string, Record<string, string>>;
  lockfile: string;
}
const sourceFile = /\.[cm]?[jt]sx?$/;

function filesUnder(dir: string): string[] {
  return Fs.readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        !["dist", "node_modules", ".vite-plus", ".turbo", ".DS_Store"].includes(entry.name),
    )
    .flatMap((entry) =>
      entry.isDirectory()
        ? filesUnder(Path.join(dir, entry.name)).map((file) => entry.name + "/" + file)
        : [entry.name],
    );
}

// Read Git objects rather than checked-out bytes. This also works in the
// server build, which fetches the commit without checking out its files.
export function nativeTree(repo: string, commit: string) {
  const tree = execFileSync("git", ["ls-tree", "-r", "-z", commit], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const result = new Map<string, string>();
  for (const entry of tree.split("\0")) {
    if (!entry) continue;
    const i = entry.indexOf("\t");
    result.set(entry.slice(i + 1), entry.slice(0, i).split(" ")[2]!);
  }
  return result;
}

export function inspectOverlay(root: string, manifest: OverlayManifest, tree: Map<string, string>) {
  const copies = new Map<string, string>();
  const replacements: Record<string, string> = {};
  const nativeImports = new Set<string>();
  const replacementSizes: Record<string, { source: string; bytes: number }> = {};
  const selectorDependencies = new Set<string>();
  for (const { from, to } of manifest.copies) {
    const source = Path.join(root, from);
    const files = Fs.statSync(source).isDirectory() ? filesUnder(source) : [""];
    for (const file of files) {
      const target = Path.posix.join(to, file);
      const path = Path.posix.join(from, file);
      if (copies.has(target)) throw new Error("Duplicate overlay destination: " + target);
      copies.set(target, path);
      const blob = tree.get(target);
      if (blob) {
        replacements[target] = blob;
        replacementSizes[target] = { source: path, bytes: Fs.statSync(Path.join(root, path)).size };
      }
      if (sourceFile.test(path) || path.endsWith(".css")) {
        const code = Fs.readFileSync(Path.join(root, path), "utf8");
        for (const [selector] of code.matchAll(
          /\[data-(?:slot|sidebar|panel|thread|composer|radix)[^\]]{0,80}\]/gu,
        )) {
          selectorDependencies.add(selector);
        }
        for (const [, specifier] of code.matchAll(
          /(?:from\s+|import\s*\(\s*|import\s+)["']((?:~\/|@t3tools\/)[^"']+)["']/g,
        )) {
          nativeImports.add(specifier!);
        }
      }
    }
  }

  const touches = new Map<string, string[]>();
  const patches = manifest.patches.map((path) => {
    const text = Fs.readFileSync(Path.join(root, path), "utf8");
    const files = Array.from(text.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm), (match) => match[2]!);
    if (!files.length) throw new Error("Missing Git diff metadata in " + path);
    for (const target of new Set(files)) {
      if (copies.has(target)) throw new Error(path + " also patches copied file " + target);
      touches.set(target, [...(touches.get(target) ?? []), Path.basename(path)]);
    }
    const added = text.match(/^\+(?!\+\+ )/gm)?.length ?? 0;
    const removed = text.match(/^-(?!-- )/gm)?.length ?? 0;
    const edits = text
      .split(/^diff --git /m)
      .slice(1)
      .map((chunk, index) => ({
        file: files[index],
        added: chunk.match(/^\+(?!\+\+ )/gm)?.length ?? 0,
        removed: chunk.match(/^-(?!-- )/gm)?.length ?? 0,
      }));
    return { path, added, removed, files, edits };
  });
  const overlaps = Object.fromEntries([...touches].filter(([, patches]) => patches.length > 1));
  const transforms = [
    "scripts/build-desktop-artifact.ts",
    "pnpm-lock.yaml",
    ...Object.keys(manifest.packageDependencies),
  ];
  const inputs = Object.fromEntries(
    transforms.map((path) => {
      const blob = tree.get(path);
      if (!blob) throw new Error("Upstream has no " + path);
      return [path, blob];
    }),
  );
  const counts = {
    patches: patches.length,
    added: patches.reduce((sum, p) => sum + p.added, 0),
    removed: patches.reduce((sum, p) => sum + p.removed, 0),
    patchedFiles: touches.size,
    overlaps: Object.keys(overlaps).length,
    copyEntries: manifest.copies.length,
    replacements: Object.keys(replacements).length,
    sourceReplacements: Object.keys(replacements).filter((file) => sourceFile.test(file)).length,
    upstreamImports: nativeImports.size,
    addedDependencies: Object.values(manifest.packageDependencies).reduce(
      (sum, deps) => sum + Object.keys(deps).length,
      0,
    ),
    packagingTransforms:
      Fs.readFileSync(Path.join(root, "scripts/desktop/artifact.ts"), "utf8").match(
        /= replaceExactOrThrow\(/g,
      )?.length ?? 0,
  };
  return {
    counts,
    patches,
    replacementSizes,
    selectorDependencies: [...selectorDependencies].sort(),
    nativeImports: [...nativeImports].sort(),
    contract: {
      inputs,
      replacements: Object.fromEntries(
        Object.entries(replacements).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
      overlaps,
    },
  };
}

export type Inventory = ReturnType<typeof inspectOverlay>;
export function contractChanges(expected: Inventory["contract"], actual: Inventory["contract"]) {
  const changes: string[] = [];
  for (const section of ["inputs", "replacements", "overlaps"] as const) {
    const old = expected[section];
    const current = actual[section];
    for (const path of new Set([...Object.keys(old), ...Object.keys(current)])) {
      if (JSON.stringify(old[path]) !== JSON.stringify(current[path])) {
        changes.push(
          section +
            " " +
            path +
            " (" +
            (old[path] ?? "absent") +
            " → " +
            (current[path] ?? "absent") +
            ")",
        );
      }
    }
  }
  return changes;
}
