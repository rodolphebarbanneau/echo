import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { IsoDateTime, WidgetHistoryEntry, WidgetSlug } from "@echo/contracts";
import { canonicalJson, isBuiltinWidgetSlug, sha256Hex } from "../persistence/EchoStore.ts";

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
      this.git(["commit", "-m", "Initialize Echo widget repository"]);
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
    return NodePath.join(this.repoRoot, slug);
  }

  private assertSafeRelPath(relPath: string): string {
    const normalized = relPath.replace(/\\/gu, "/");
    if (
      !normalized ||
      normalized.startsWith("/") ||
      /^[a-zA-Z]:/u.test(normalized) ||
      normalized.split("/").some((seg) => seg === ".." || seg === "." || seg.length === 0) ||
      normalized.includes("\0")
    ) {
      throw new Error(`Unsafe widget file path rejected: ${relPath}`);
    }
    return normalized;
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
    const out: Record<string, string> = {};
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
  } {
    const dir = this.widgetDir(slug);
    const resolvedDir = NodePath.resolve(dir);

    // Validate EVERY entry BEFORE touching or deleting existing files on disk
    const validatedEntries: Array<{
      readonly rel: string;
      readonly target: string;
      readonly content: string;
    }> = [];
    for (const [rawRel, content] of Object.entries(files)) {
      const rel = this.assertSafeRelPath(rawRel);
      const target = NodePath.resolve(resolvedDir, rel);
      this.assertWithinDir(resolvedDir, target, rawRel);
      validatedEntries.push({ rel, target, content });
    }

    if (NodeFS.existsSync(dir)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
    NodeFS.mkdirSync(dir, { recursive: true });

    const safeFiles: Record<string, string> = {};
    for (const entry of validatedEntries) {
      NodeFS.mkdirSync(NodePath.dirname(entry.target), { recursive: true });
      NodeFS.writeFileSync(entry.target, entry.content, "utf8");
      safeFiles[entry.rel] = entry.content;
    }

    this.git(["add", "-A", "--", slug]);
    const status = this.git(["status", "--porcelain", "--", slug]);
    if (status.length > 0) {
      this.git(["commit", "-m", commitMessage]);
    }
    const commitSha = this.git(["rev-parse", "HEAD"]);
    const manifestRaw = safeFiles["widget.json"] ?? "";
    const manifestDigest = sha256Hex(manifestRaw);
    const codeEntries = Object.fromEntries(
      Object.entries(safeFiles).filter(([k]) => k !== "widget.json"),
    );
    const codeDigest = sha256Hex(canonicalJson(codeEntries));
    return { commitSha, manifestDigest, codeDigest };
  }

  delete(slug: WidgetSlug): boolean {
    const dir = this.widgetDir(slug);
    if (!NodeFS.existsSync(dir)) return false;
    NodeFS.rmSync(dir, { recursive: true, force: true });
    this.git(["add", "-A", "--", slug]);
    const status = this.git(["status", "--porcelain", "--", slug]);
    if (status.length > 0) {
      this.git(["commit", "-m", `Delete widget "${slug}"`]);
    }
    return true;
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
      const rel = this.assertSafeRelPath(treePath.slice(prefix.length));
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
    return {
      ...saved,
      files,
    };
  }
}
