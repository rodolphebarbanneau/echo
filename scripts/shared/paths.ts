import { join, resolve } from "node:path";

// Work from any current directory, including an isolated upstream candidate.
export const REPO_ROOT = resolve(import.meta.dirname, "../..");
export const BUILD_DIR = join(REPO_ROOT, ".build", "t3code");
