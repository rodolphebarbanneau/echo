import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { execFileSync } from "node:child_process";
import { BUILD_DIR } from "./paths.ts";

export function requireBuild() {
  if (!Fs.existsSync(BUILD_DIR)) {
    throw new Error(`Build tree missing at ${BUILD_DIR}. Run: npm run overlay:apply`);
  }
}

/** TanStack types come from the generated route tree. A fresh checkout contains only upstream routes. */
export function ensureWebRoutes(buildDir: string, vp: string): void {
  const routes = Path.join(buildDir, "apps", "web", "src", "routeTree.gen.ts");
  if (Fs.existsSync(routes) && Fs.readFileSync(routes, "utf8").includes("/settings/workspaces"))
    return;
  console.log("[overlay] Generating TanStack routes via the web build...");
  execFileSync(vp, ["run", "--filter", "@t3tools/web", "build"], {
    cwd: buildDir,
    stdio: "inherit",
  });
}

export function resolveVpBinary(): string {
  const pathDirs = (Process.env.PATH ?? "")
    .split(Path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const candidates =
    Process.platform === "win32"
      ? [
          Path.join(Process.env.LOCALAPPDATA ?? "", "vite-plus", "bin", "vp.exe"),
          Path.join(Process.env.USERPROFILE ?? "", ".vite-plus", "bin", "vp.exe"),
          ...pathDirs.flatMap((dir) => [Path.join(dir, "vp.exe"), Path.join(dir, "vp.cmd")]),
        ]
      : [
          Path.join(Process.env.HOME ?? "", ".vite-plus", "bin", "vp"),
          Path.join(Process.env.HOME ?? "", ".local", "bin", "vp"),
          ...pathDirs.map((dir) => Path.join(dir, "vp")),
        ];
  for (const candidate of candidates) {
    if (candidate.includes(Path.sep) && Fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "vp";
}
