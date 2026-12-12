// oxlint-disable effecttsgo/node-builtin-import -- Synchronous Git commits and same-filesystem renames protect unsaved widget files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { IsoDateTime, WidgetHistoryEntry, WidgetSlug } from "@echo/contracts";
import { isBuiltinWidgetSlug } from "../persistence/OrchestrationStore.ts";
import { normalizeWidgetPath, widgetFileDigests, WidgetFilePaths } from "./WidgetFiles.ts";

/**
 * Single writer to the git-backed local widget repository `<echo-home>/widgets/` (Spec 8.3).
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
      this.git(["config", "user.name", "Echo Widget Repository"]);
      this.git(["config", "user.email", "echo-widgets@local"]);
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

  private git(args: ReadonlyArray<string>): string {
    return NodeChildProcess.execFileSync("git", [...args], {
      cwd: this.repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  }

  private widgetDir(slug: WidgetSlug): string {
    if (isBuiltinWidgetSlug(slug)) {
      throw new Error(`Built-in widget slug "${slug}" is reserved and cannot be modified.`);
    }
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) {
      throw new Error(`Invalid widget slug: ${slug}`);
    }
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
    return entries
      .filter(
        (e) =>
          e.isDirectory() &&
          !e.name.startsWith(".") &&
          /^[a-z0-9][a-z0-9-]{0,62}$/.test(e.name) &&
          !isBuiltinWidgetSlug(e.name),
      )
      .map((e) => e.name as WidgetSlug);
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
    const output = this.git([
      "log",
      `-n`,
      String(limit),
      `--format=${format}`,
      "--",
      slug,
    ]);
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
    const rawTreeList = NodeChildProcess.execFileSync(
      "git",
      ["ls-tree", "-r", "-z", "--name-only", commitSha, "--", slug],
      {
        cwd: this.repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const treePaths = rawTreeList.split("\0").filter((entry) => entry.length > 0);
    if (treePaths.length === 0) {
      throw new Error(`Widget "${slug}" not found at commit ${commitSha}.`);
    }

    const prefix = `${slug}/`;
    const files: Record<string, string> = {};
    for (const treePath of treePaths) {
      if (!treePath.startsWith(prefix)) continue;
      const rel = normalizeWidgetPath(treePath.slice(prefix.length), "Unsafe widget file path rejected");
      const content = NodeChildProcess.execFileSync(
        "git",
        ["show", `${commitSha}:${treePath}`],
        {
          cwd: this.repoRoot,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      files[rel] = content;
    }

    const saved = this.saveFiles(slug, files, `Restore widget "${slug}" to ${commitSha.slice(0, 7)}`);
    return saved;
  }
}
