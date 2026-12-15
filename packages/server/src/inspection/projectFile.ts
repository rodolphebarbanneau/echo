// oxlint-disable effecttsgo/node-builtin-import -- Read by handle and verify file identity against the project tree.
import * as NodeFS from "node:fs/promises";
import { constants } from "node:fs";
import * as Path from "node:path";
import { isProjectFileLocation as validLocation, isProtectedProjectRoot } from "@echo/contracts";

export const MAX_INSPECTION_FILE_BYTES = 256 * 1024;
export type VerifiedProjectFile =
  | { readonly status: "available"; readonly contents: string }
  | { readonly status: "absent" | "inaccessible" | "unverifiable"; readonly reason: string };

const systemRoots = process.platform === "win32" ? [] : ["/proc", "/sys", "/dev"];

const denied = {
  status: "inaccessible",
  reason: "The requested path is protected or resolves through a link.",
} as const;
const changed = {
  status: "unverifiable",
  reason: "The file changed during inspection. Retry the read.",
} as const;
const missing = { status: "absent", reason: "The file does not exist in this Project." } as const;

function inside(root: string, file: string) {
  const relative = Path.relative(root, file);
  return relative !== ".." && !relative.startsWith(".." + Path.sep) && !Path.isAbsolute(relative);
}

async function canonical(path: string) {
  return NodeFS.realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return Path.resolve(path);
    throw error;
  });
}

// No directory creation, checkout, shell or watcher. Reject both directory links
// and aliased files, even if the destination sits inside the same Project.
export async function readVerifiedProjectFile(
  workspaceRoot: string,
  relativePath: string,
  protectedRoots: readonly string[],
): Promise<VerifiedProjectFile> {
  if (
    !validLocation(relativePath, workspaceRoot) ||
    !Path.isAbsolute(workspaceRoot) ||
    /^(?:\\\\|\/\/)/u.test(workspaceRoot)
  )
    return denied;
  // Never probe system paths outside a restricted host's filesystem permissions.
  // The root and each path segment must also match their real paths below.
  const target = Path.resolve(workspaceRoot, relativePath);
  if (systemRoots.some((base) => inside(base, target))) return denied;
  try {
    const root = await NodeFS.realpath(workspaceRoot);
    if (isProtectedProjectRoot(root) || Path.relative(Path.resolve(workspaceRoot), root) !== "")
      return denied;
    if (!(await NodeFS.lstat(workspaceRoot)).isDirectory() || /^(?:\\\\|\/\/)/u.test(root))
      return denied;
    const protectedPaths = await Promise.all(protectedRoots.map(canonical));
    if (!inside(root, target) || protectedPaths.some((base) => inside(base, target))) return denied;
    async function verify() {
      let path = root;
      const parts = relativePath.split("/");
      for (const [index, part] of parts.entries()) {
        path = Path.join(path, part);
        const info = await NodeFS.lstat(path, { bigint: true });
        if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n)
          return null;
        if (index === parts.length - 1 && (await NodeFS.realpath(path)) === target) return info;
      }
      return null;
    }
    const before = await verify().catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    });
    if (before === undefined) return missing;
    if (!before) return denied;
    if (before.size > BigInt(MAX_INSPECTION_FILE_BYTES))
      return {
        status: "inaccessible",
        reason: "File inspection is limited to 256 KiB of UTF-8 text.",
      };
    const same = (stat: typeof before | null) =>
      stat?.dev === before.dev &&
      stat.ino === before.ino &&
      stat.ctimeNs === before.ctimeNs &&
      stat.size === before.size &&
      stat.nlink === 1n &&
      stat.isFile();
    const handle = await NodeFS.open(
      target,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      if (!same(await handle.stat({ bigint: true })) || !same(await verify())) return changed;
      const bytes = Buffer.alloc(Number(before.size));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return changed;
        offset += bytesRead;
      }
      if (
        !same(await handle.stat({ bigint: true })) ||
        !same(await verify()) ||
        (await NodeFS.realpath(workspaceRoot)) !== root
      )
        return changed;
      if (!bytes.includes(0)) {
        try {
          return {
            status: "available",
            contents: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          };
        } catch {
          /* Invalid UTF-8 is not text. */
        }
      }
      return { status: "inaccessible", reason: "Only UTF-8 text files can be inspected." };
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM" || code === "ELOOP" || code === "ENOTDIR")
      return denied;
    return {
      status: "unverifiable",
      reason: "Could not verify the Project folder or open the file.",
    };
  }
}
