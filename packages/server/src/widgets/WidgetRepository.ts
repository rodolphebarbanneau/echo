import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Path from "node:path";
import type { IsoDateTime, WidgetHistoryEntry, WidgetSlug } from "@echo/contracts";
import { canonicalJson, sha256Hex } from "../persistence/EchoStore.ts";

/**
 * Single writer to the git-backed local widget repository `<echo-home>/widgets/` (Spec 8.3).
 * Every edit, import, and restore creates a clean git commit.
 */
export class WidgetRepository {
  readonly repoRoot: string;

  constructor(echoHome: string) {
    this.repoRoot = Path.join(echoHome, "widgets");
    this.ensureInitialized();
  }

  private ensureInitialized(): void {
    Fs.mkdirSync(this.repoRoot, { recursive: true });
    if (!Fs.existsSync(Path.join(this.repoRoot, ".git"))) {
      this.git(["init"]);
      this.git(["config", "user.name", "Echo Widget Repository"]);
      this.git(["config", "user.email", "echo-widgets@local"]);
      const readme = Path.join(this.repoRoot, "README.md");
      Fs.writeFileSync(
        readme,
        "# Echo Widgets\n\nGit-backed local storage for custom Echo widgets.\n",
        "utf8",
      );
      this.git(["add", "README.md"]);
      this.git(["commit", "-m", "Initialize Echo widget repository"]);
    }
  }

  private git(args: ReadonlyArray<string>): string {
    return execFileSync("git", [...args], {
      cwd: this.repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }

  private widgetDir(slug: WidgetSlug): string {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) {
      throw new Error(`Invalid widget slug: ${slug}`);
    }
    return Path.join(this.repoRoot, slug);
  }

  private assertSafeRelPath(relPath: string): string {
    const normalized = relPath.replace(/\\/g, "/");
    if (
      normalized.startsWith("/") ||
      /^[a-zA-Z]:/.test(normalized) ||
      normalized.split("/").includes("..") ||
      normalized.includes("\0")
    ) {
      throw new Error(`Unsafe widget file path rejected: ${relPath}`);
    }
    return normalized;
  }

  listSlugs(): ReadonlyArray<WidgetSlug> {
    if (!Fs.existsSync(this.repoRoot)) return [];
    const entries = Fs.readdirSync(this.repoRoot, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && /^[a-z0-9][a-z0-9-]{0,62}$/.test(e.name))
      .map((e) => e.name as WidgetSlug);
  }

  readFiles(slug: WidgetSlug): Record<string, string> {
    const dir = this.widgetDir(slug);
    if (!Fs.existsSync(dir)) return {};
    const out: Record<string, string> = {};
    const walk = (current: string, relBase: string) => {
      for (const entry of Fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.name === ".git") continue;
        const abs = Path.join(current, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          walk(abs, rel);
        } else if (entry.isFile()) {
          out[rel] = Fs.readFileSync(abs, "utf8");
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
    if (Fs.existsSync(dir)) {
      Fs.rmSync(dir, { recursive: true, force: true });
    }
    Fs.mkdirSync(dir, { recursive: true });

    const safeFiles: Record<string, string> = {};
    for (const [rawRel, content] of Object.entries(files)) {
      const rel = this.assertSafeRelPath(rawRel);
      const target = Path.resolve(dir, rel);
      if (!target.startsWith(Path.resolve(dir))) {
        throw new Error(`Path escape rejected: ${rawRel}`);
      }
      Fs.mkdirSync(Path.dirname(target), { recursive: true });
      Fs.writeFileSync(target, content, "utf8");
      safeFiles[rel] = content;
    }

    this.git(["add", "-A", slug]);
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

  listHistory(slug: WidgetSlug, limit = 30): ReadonlyArray<WidgetHistoryEntry> {
    const dir = this.widgetDir(slug);
    if (!Fs.existsSync(dir)) return [];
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
    if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
      throw new Error(`Invalid commit SHA: ${commitSha}`);
    }
    this.git(["checkout", commitSha, "--", slug]);
    const files = this.readFiles(slug);
    const saved = this.saveFiles(slug, files, `Restore widget "${slug}" to ${commitSha.slice(0, 7)}`);
    return {
      ...saved,
      files,
    };
  }
}
