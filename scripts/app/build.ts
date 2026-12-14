import { execFileSync } from "node:child_process";
import { requireBuild, resolveVpBinary } from "../shared/toolchain.ts";
import { BUILD_DIR } from "../shared/paths.ts";

requireBuild();
const args = process.argv.slice(2);
execFileSync(resolveVpBinary(), ["run", ...args, "build"], { cwd: BUILD_DIR, stdio: "inherit" });
