// oxlint-disable effecttsgo/node-builtin-import -- Synchronous Git commits and same-filesystem renames protect unsaved widget files.
import { epochMillis } from "../time.ts";
import { widgetGitEnvironment } from "./widgetGit.ts";
import * as NodeOS from "node:os";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { IsoDateTime, WidgetHistoryEntry, WidgetSlug } from "@echo/contracts";
import { assertCustomWidgetSlug, isCustomWidgetSlug } from "./widgetIdentity.ts";
import {
  decodeUtf8Strict,
  isWellFormedText,
  normalizeWidgetPath,
  widgetFileDigests,
  WidgetFilePaths,
} from "./WidgetFiles.ts";

const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const GIT_IDENTITY = { name: "Echo Widget Repository", email: "echo-widgets@local" } as const;

/**
 * `.git/info/attributes` outranks every `.gitattributes` file. Widget files are stored byte for
 * byte, so a restore returns exactly what was saved whatever a widget's own attributes ask for.
 */
const EXACT_ATTRIBUTES = "* -text -eol -filter -ident -working-tree-encoding\n";

/** Says what failed and which limit was hit, without the full command line. */
function gitFailure(command: string | undefined, error: unknown): Error {
  const failure = error as NodeJS.ErrnoException & { readonly stderr?: unknown };
  const what = `git ${command ?? ""}`.trim();
  if (failure.code === "ENOENT") {
    return new Error("Git is not installed or not on PATH.", { cause: error });
  }
  if (failure.code === "ETIMEDOUT") {
    return new Error(
      `Widget repository: ${what} did not finish within ${GIT_TIMEOUT_MS / 1000} seconds.`,
      { cause: error },
    );
  }
  if (failure.code === "ENOBUFS") {
    return new Error(
      `Widget repository: ${what} returned more than ${GIT_MAX_OUTPUT_BYTES} bytes.`,
      { cause: error },
    );
  }
  const detail = Buffer.isBuffer(failure.stderr)
    ? failure.stderr.toString("utf8").trim().slice(0, 500)
    : "";
  return new Error(`Widget repository: ${what} failed${detail ? `: ${detail}` : "."}`, {
    cause: error,
  });
}

/**
 * Single writer to the git-backed local widget repository `<echo-home>/widgets/`.
 * Every edit, import, and restore creates a clean git commit.
 */
export class WidgetRepository {
  readonly repoRoot: string;

  constructor(echoHome: string) {
    this.repoRoot = NodePath.join(echoHome, "widgets");
    this.ensureInitialized();
  }

  private ensureInitialized(): void {
    NodeFS.mkdirSync(this.repoRoot, { recursive: true });
    if (!NodeFS.existsSync(NodePath.join(this.repoRoot, ".git"))) {
      this.git(["init"]);
      this.git(["config", "user.name", GIT_IDENTITY.name]);
      this.git(["config", "user.email", GIT_IDENTITY.email]);
      const readme = NodePath.join(this.repoRoot, "README.md");
      NodeFS.writeFileSync(
        readme,
        "# Echo Widgets\n\nGit-backed local storage for custom Echo widgets.\n",
        "utf8",
      );
      this.git(["add", "README.md"]);
      this.git(["commit", "-m", "Initialize Echo widget repository", "--", "README.md"]);
    }
  }

  // Migration previews open existing repositories before taking a backup. Only install
  // the byte-preserving rule on a write, keeping any local attributes intact.
  private ensureExactAttributes(): void {
    const info = NodePath.join(this.repoRoot, ".git", "info");
    NodeFS.mkdirSync(info, { recursive: true });
    const attributes = NodePath.join(info, "attributes");
    const stat = NodeFS.lstatSync(attributes, { throwIfNoEntry: false });
    if (!NodeFS.lstatSync(info).isDirectory() || (stat && !stat.isFile())) {
      throw new Error("Expected a regular Git attributes file in the widget repository.");
    }
    const current = stat ? NodeFS.readFileSync(attributes, "utf8") : "";
    if (current === EXACT_ATTRIBUTES || current.endsWith("\n" + EXACT_ATTRIBUTES)) return;
    const separator = current && !current.endsWith("\n") ? "\n" : "";
    NodeFS.appendFileSync(attributes, separator + EXACT_ATTRIBUTES, "utf8");
  }

  /**
   * Runs Git on this repository only. Nothing of the machine's Git setup applies: no user or
   * system config, no inherited `GIT_*` variable, credential, proxy, hook, signing program,
   * attribute filter or background maintenance. `PATH` and the Windows system variables are
   * kept so Git itself can start (see `widgetGitEnvironment`).
   */
  private gitBytes(args: ReadonlyArray<string>): Buffer {
    const tmp = NodeOS.tmpdir();
    const settings: ReadonlyArray<readonly [string, string]> = [
      ["core.hooksPath", "/dev/null"],
      ["core.autocrlf", "false"],
      ["core.safecrlf", "false"],
      ["core.fsmonitor", "false"],
      ["core.symlinks", "false"],
      ["core.longpaths", "true"],
      ["commit.gpgSign", "false"],
      ["tag.gpgSign", "false"],
      ["gc.auto", "0"],
      ["maintenance.auto", "false"],
      ["credential.helper", ""],
      ["protocol.allow", "never"],
      ["submodule.recurse", "false"],
      // The identity does not depend on a config file that an interrupted setup never wrote.
      ["user.name", GIT_IDENTITY.name],
      ["user.email", GIT_IDENTITY.email],
      ["safe.directory", this.repoRoot.replaceAll("\\", "/")],
    ];
    try {
      return NodeChildProcess.execFileSync(
        "git",
        [...settings.flatMap(([key, value]) => ["-c", `${key}=${value}`]), ...args],
        {
          env: {
            ...widgetGitEnvironment(NodePath.join(this.repoRoot, ".git")),
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_SYSTEM: "/dev/null",
            // This repository never talks to a remote.
            GIT_ALLOW_PROTOCOL: "",
            TMPDIR: tmp,
            TEMP: tmp,
            TMP: tmp,
          },
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_OUTPUT_BYTES,
          cwd: this.repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
    } catch (error) {
      throw gitFailure(args[0], error);
    }
  }

  private git(args: ReadonlyArray<string>): string {
    return this.gitBytes(args).toString("utf8").trim();
  }

  /**
   * A Git command stopped at its time limit can leave `index.lock` behind, which would block
   * every later save. This class is the only writer, so an old lock belongs to no one.
   */
  private clearStaleIndexLock(): void {
    const lock = NodePath.join(this.repoRoot, ".git", "index.lock");
    const stat = NodeFS.statSync(lock, { throwIfNoEntry: false });
    if (stat && epochMillis() - stat.mtimeMs > 4 * GIT_TIMEOUT_MS) {
      NodeFS.rmSync(lock, { force: true });
    }
  }

  private widgetDir(slug: WidgetSlug): string {
    assertCustomWidgetSlug(slug);
    const dir = NodePath.join(this.repoRoot, slug);
    const stat = NodeFS.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) {
      throw new Error(`Expected a widget directory at "${slug}".`);
    }
    return dir;
  }

  private assertWithinDir(dir: string, target: string, rawRel: string): void {
    const rel = NodePath.relative(NodePath.resolve(dir), NodePath.resolve(target));
    if (rel.length === 0 || rel.startsWith("..") || NodePath.isAbsolute(rel)) {
      throw new Error(`Path escape rejected: ${rawRel}`);
    }
  }

  listSlugs(): ReadonlyArray<WidgetSlug> {
    if (!NodeFS.existsSync(this.repoRoot)) return [];
    const entries = NodeFS.readdirSync(this.repoRoot, { withFileTypes: true });
    return entries.flatMap((e) => (e.isDirectory() && isCustomWidgetSlug(e.name) ? [e.name] : []));
  }

  readFiles(slug: WidgetSlug): Record<string, string> {
    const dir = this.widgetDir(slug);
    if (!NodeFS.existsSync(dir)) return {};
    const out: Record<string, string> = Object.create(null);
    const walk = (current: string, relBase: string) => {
      for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
        if (entry.name === ".git") continue;
        const abs = NodePath.join(current, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          walk(abs, rel);
        } else if (entry.isFile()) {
          out[rel] = NodeFS.readFileSync(abs, "utf8");
        }
      }
    };
    walk(dir, "");
    return out;
  }

  // SQLite and Git cannot commit together. Until the matching record is durable, a
  // restart must recover the incoming files as untrusted, even on a brand new slug.
  private importMarker(slug: WidgetSlug) {
    return NodePath.join(this.repoRoot, ".git", "echo-import-" + assertCustomWidgetSlug(slug));
  }

  beginImport(slug: WidgetSlug, files: Readonly<Record<string, string>>): void {
    NodeFS.writeFileSync(this.importMarker(slug), JSON.stringify(widgetFileDigests(files)), {
      flush: true,
    });
  }

  isInterruptedImport(slug: WidgetSlug, files: Readonly<Record<string, string>>): boolean {
    const marker = this.importMarker(slug);
    return (
      NodeFS.existsSync(marker) &&
      NodeFS.readFileSync(marker, "utf8") === JSON.stringify(widgetFileDigests(files))
    );
  }

  finishImport(slug: WidgetSlug): void {
    NodeFS.rmSync(this.importMarker(slug), { force: true });
  }

  saveFiles(
    slug: WidgetSlug,
    files: Readonly<Record<string, string>>,
    commitMessage: string,
  ): {
    readonly commitSha: string;
    readonly manifestDigest: string;
    readonly codeDigest: string;
    readonly files: Record<string, string>;
  } {
    const paths = new WidgetFilePaths();
    const safeFiles: Record<string, string> = {};
    for (const [rawRel, content] of Object.entries(files)) {
      const rel = paths.add(rawRel, "Unsafe widget file path rejected");
      // Writing an unpaired surrogate replaces it, so the file would no longer match its digest.
      if (typeof content !== "string" || !isWellFormedText(content)) {
        throw new Error(`Widget file "${rel}" is not valid Unicode text.`);
      }
      safeFiles[rel] = content;
    }
    if (Object.keys(safeFiles).length === 0) {
      throw new Error("Cannot save an empty widget. Use delete to remove it.");
    }

    this.commitWidget(slug, safeFiles, commitMessage);
    const commitSha = this.git(["log", "-1", "--format=%H", "--", slug]);
    return { commitSha, files: safeFiles, ...widgetFileDigests(safeFiles) };
  }

  delete(slug: WidgetSlug): boolean {
    if (!NodeFS.existsSync(this.widgetDir(slug))) return false;
    this.commitWidget(slug, null, `Delete widget "${slug}"`);
    return true;
  }

  private commitWidget(
    slug: WidgetSlug,
    files: Readonly<Record<string, string>> | null,
    commitMessage: string,
  ): void {
    const dir = this.widgetDir(slug);
    if (files !== null) this.ensureExactAttributes();
    this.clearStaleIndexLock();
    // Keep the previous directory on the same filesystem until Git confirms the change.
    const staging = NodeFS.mkdtempSync(NodePath.join(this.repoRoot, ".save-"));
    const next = NodePath.join(staging, "next");
    const previous = NodePath.join(staging, "previous");
    try {
      for (const [rel, content] of Object.entries(files ?? {})) {
        const target = NodePath.resolve(next, rel);
        this.assertWithinDir(next, target, rel);
        NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
        NodeFS.writeFileSync(target, content, { encoding: "utf8", flag: "wx" });
      }
      if (NodeFS.existsSync(dir)) NodeFS.renameSync(dir, previous);
      let staged = false;
      try {
        if (files === null) {
          this.git(["rm", "--cached", "-r", "-f", "--ignore-unmatch", "--", slug]);
        } else {
          NodeFS.renameSync(next, dir);
          this.git(["add", "-f", "-A", "--", slug]);
        }
        staged = true;
        if (this.git(["diff", "--cached", "--name-only", "--", slug])) {
          this.git(["commit", "-m", commitMessage, "--", slug]);
        }
      } catch (error) {
        if (NodeFS.existsSync(dir)) NodeFS.renameSync(dir, next);
        if (NodeFS.existsSync(previous)) NodeFS.renameSync(previous, dir);
        if (staged) this.git(["reset", "--quiet", "HEAD", "--", slug]);
        throw error;
      }
      NodeFS.rmSync(previous, { recursive: true, force: true });
    } finally {
      // If rollback itself failed, keep the backup available for recovery.
      if (!NodeFS.existsSync(previous)) NodeFS.rmSync(staging, { recursive: true, force: true });
    }
  }

  listHistory(slug: WidgetSlug, limit = 30): ReadonlyArray<WidgetHistoryEntry> {
    const dir = this.widgetDir(slug);
    if (!NodeFS.existsSync(dir)) return [];
    const format = "%H%x1f%s%x1f%aI";
    const output = this.git(["log", `-n`, String(limit), `--format=${format}`, "--", slug]);
    if (!output) return [];
    return output
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [commitSha = "", message = "", at = ""] = line.split("\x1f");
        return {
          commitSha,
          message,
          at: at as IsoDateTime,
        };
      });
  }

  restore(
    slug: WidgetSlug,
    commitSha: string,
  ): {
    readonly commitSha: string;
    readonly files: Record<string, string>;
    readonly manifestDigest: string;
    readonly codeDigest: string;
  } {
    this.widgetDir(slug);
    if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
      throw new Error(`Invalid commit SHA: ${commitSha}`);
    }
    const rawTreeList = decodeUtf8Strict(
      this.gitBytes(["ls-tree", "-r", "-z", "--name-only", commitSha, "--", slug]),
    );
    if (rawTreeList === null) {
      throw new Error(`Widget "${slug}" at commit ${commitSha} has a file name that is not UTF-8.`);
    }
    const treePaths = rawTreeList.split("\0").filter((entry) => entry.length > 0);
    if (treePaths.length === 0) {
      throw new Error(`Widget "${slug}" not found at commit ${commitSha}.`);
    }

    const prefix = `${slug}/`;
    const files: Record<string, string> = {};
    for (const treePath of treePaths) {
      if (!treePath.startsWith(prefix)) continue;
      const rel = normalizeWidgetPath(
        treePath.slice(prefix.length),
        "Unsafe widget file path rejected",
      );
      // The stored bytes, decoded exactly: a lossy decode would restore a corrupted file.
      const content = decodeUtf8Strict(
        this.gitBytes(["cat-file", "blob", `${commitSha}:${treePath}`]),
      );
      if (content === null) {
        throw new Error(
          `Widget file "${rel}" at commit ${commitSha.slice(0, 7)} is not valid UTF-8 and cannot be restored.`,
        );
      }
      files[rel] = content;
    }

    const saved = this.saveFiles(
      slug,
      files,
      `Restore widget "${slug}" to ${commitSha.slice(0, 7)}`,
    );
    return saved;
  }
}
