import { execFileSync } from "node:child_process";
import * as Path from "node:path";
import { ensureWebRoutes, resolveVpBinary, requireBuild } from "../shared/toolchain.ts";
import { REPO_ROOT, BUILD_DIR } from "../shared/paths.ts";

requireBuild();
const vp = resolveVpBinary();
ensureWebRoutes(BUILD_DIR, vp);
execFileSync(vp, ["run", "--filter", "@echo/*", "typecheck"], {
  cwd: BUILD_DIR,
  stdio: "inherit",
});
// The injected server modules run without browser globals. Typecheck them with
// Node's Web Crypto types, separately from the browser scenarios.
for (const config of ["tsconfig.json", "scripts/offline/tsconfig.json"]) {
  execFileSync(
    vp,
    ["exec", "--", "effect-tsgo", "tsrs", "--noEmit", "-p", Path.join(REPO_ROOT, config)],
    {
      cwd: BUILD_DIR,
      stdio: "inherit",
    },
  );
}
// T3 Code 0.1.16 removed the application-level typecheck scripts.
for (const app of ["server", "desktop", "web"]) {
  execFileSync(vp, ["exec", "--", "effect-tsgo", "tsrs", "--noEmit"], {
    cwd: Path.join(BUILD_DIR, "apps", app),
    stdio: "inherit",
  });
}
