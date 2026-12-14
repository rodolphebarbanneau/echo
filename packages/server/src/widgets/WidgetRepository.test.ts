// oxlint-disable effecttsgo/node-builtin-import -- Exercise Git against actual files, attributes, and lock timestamps in temporary repositories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { WidgetSlug } from "@echo/contracts";
import { widgetGitEnvironment } from "./widgetGit.ts";
import { WidgetRepository } from "./WidgetRepository.ts";

const SLUG = "demo-widget" as WidgetSlug;
const FILES: Record<string, string> = {
  "widget.json": '{\n  "id": "demo-widget"\n}\n',
  "index.ts": "export default 1;\n",
  "lib/format.ts": "export const label = 'Deploys';\n",
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  cleanups.push(() =>
    NodeFS.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  return dir;
}

/** Git for the test's own setup and checks, kept away from the developer's configuration. */
function testGit(repoRoot: string, ...args: Array<string>): Buffer {
  return NodeChildProcess.execFileSync(
    "git",
    [
      "-c",
      "safe.directory=*",
      "-c",
      "core.autocrlf=false",
      "-c",
      "user.name=Test Setup",
      "-c",
      "user.email=setup@test.invalid",
      ...args,
    ],
    {
      cwd: repoRoot,
      env: widgetGitEnvironment(NodePath.join(repoRoot, ".git")),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
}

function withEnv<T>(overrides: Readonly<Record<string, string>>, run: () => T): T {
  const previous = new Map(Object.keys(overrides).map((key) => [key, process.env[key]] as const));
  Object.assign(process.env, overrides);
  try {
    return run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("WidgetRepository Git isolation", () => {
  it("ignores the machine's Git config, hooks, signing and GIT_* variables", () => {
    const ambient = tempDir("echo-widget-ambient-");
    const hooks = NodePath.join(ambient, "hooks");
    NodeFS.mkdirSync(hooks);
    const hookMarker = NodePath.join(ambient, "hook-ran");
    for (const hook of ["pre-commit", "commit-msg", "post-commit"]) {
      NodeFS.writeFileSync(
        NodePath.join(hooks, hook),
        `#!/bin/sh\necho ran > "${hookMarker.replaceAll("\\", "/")}"\nexit 1\n`,
        { mode: 0o755 },
      );
    }
    const gitconfig = NodePath.join(ambient, ".gitconfig");
    NodeFS.writeFileSync(
      gitconfig,
      [
        "[user]",
        "\tname = Ambient User",
        "\temail = ambient@machine.invalid",
        "[core]",
        `\thooksPath = ${hooks.replaceAll("\\", "/")}`,
        "\tautocrlf = true",
        "[commit]",
        "\tgpgSign = true",
        "[gpg]",
        `\tprogram = ${NodePath.join(ambient, "no-such-gpg").replaceAll("\\", "/")}`,
        "",
      ].join("\n"),
    );

    const home = tempDir("echo-widget-home-");
    const elsewhere = NodePath.join(ambient, "elsewhere");
    const content = { ...FILES, "index.ts": "line one\r\nline two\r\n" };
    const repo = withEnv(
      {
        HOME: ambient,
        USERPROFILE: ambient,
        XDG_CONFIG_HOME: ambient,
        GIT_CONFIG_GLOBAL: gitconfig,
        GIT_CONFIG_SYSTEM: gitconfig,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "commit.gpgSign",
        GIT_CONFIG_VALUE_0: "true",
        GIT_DIR: NodePath.join(elsewhere, ".git"),
        GIT_WORK_TREE: elsewhere,
        GIT_INDEX_FILE: NodePath.join(elsewhere, "index"),
        GIT_OBJECT_DIRECTORY: NodePath.join(elsewhere, "objects"),
        GIT_AUTHOR_NAME: "Ambient Author",
        GIT_AUTHOR_EMAIL: "author@machine.invalid",
        GIT_COMMITTER_NAME: "Ambient Committer",
        GIT_COMMITTER_EMAIL: "committer@machine.invalid",
        GIT_EXEC_PATH: elsewhere,
        GIT_TEMPLATE_DIR: elsewhere,
      },
      () => {
        const created = new WidgetRepository(home);
        const saved = created.saveFiles(SLUG, content, "Save under a hostile environment");
        expect(saved.commitSha).toMatch(/^[0-9a-f]{40,64}$/);
        expect(created.readFiles(SLUG)).toEqual(content);
        expect(created.listHistory(SLUG).map((entry) => entry.message)).toEqual([
          "Save under a hostile environment",
        ]);
        expect(created.restore(SLUG, saved.commitSha).files).toEqual(content);
        expect(created.delete(SLUG)).toBe(true);
        created.saveFiles(SLUG, content, "Save again");
        return created;
      },
    );

    expect(NodeFS.existsSync(hookMarker)).toBe(false);
    expect(NodeFS.existsSync(elsewhere)).toBe(false);
    const identities = testGit(repo.repoRoot, "log", "--format=%an <%ae> / %cn <%ce>")
      .toString("utf8")
      .trim()
      .split(/\r?\n/u);
    expect(identities.length).toBeGreaterThanOrEqual(3);
    expect(new Set(identities)).toEqual(
      new Set([
        "Echo Widget Repository <echo-widgets@local> / Echo Widget Repository <echo-widgets@local>",
      ]),
    );
    // Stored as written: the ambient autocrlf setting did not rewrite line endings.
    expect(testGit(repo.repoRoot, "cat-file", "blob", `HEAD:${SLUG}/index.ts`).toString()).toBe(
      content["index.ts"],
    );
    expect(testGit(repo.repoRoot, "status", "--porcelain").toString()).toBe("");
  });

  it("stores and restores files byte for byte whatever the widget's own attributes say", () => {
    const repo = new WidgetRepository(tempDir("echo-widget-home-"));
    const v1 = {
      ...FILES,
      ".gitattributes": "* text eol=lf\n*.ts ident\n*.md working-tree-encoding=UTF-16\n",
      "index.ts": "﻿// $Id: 0123abc $\r\nexport default 1;\r\n",
      "notes.md": "café \u{1F600}\r\n",
    };
    const first = repo.saveFiles(SLUG, v1, "v1");
    expect(testGit(repo.repoRoot, "cat-file", "blob", `HEAD:${SLUG}/index.ts`).toString()).toBe(
      v1["index.ts"],
    );
    repo.saveFiles(SLUG, { ...FILES, "index.ts": "export default 2;\n" }, "v2");
    const restored = repo.restore(SLUG, first.commitSha);
    expect(restored.files).toEqual(v1);
    expect(repo.readFiles(SLUG)).toEqual(v1);
    expect(restored.codeDigest).toBe(first.codeDigest);
    expect(restored.manifestDigest).toBe(first.manifestDigest);
  });

  it("keeps working on a repository that an earlier version created with ambient Git", () => {
    const home = tempDir("echo-widget-home-");
    const repoRoot = NodePath.join(home, "widgets");
    NodeFS.mkdirSync(NodePath.join(repoRoot, SLUG, "lib"), { recursive: true });
    for (const [name, content] of Object.entries(FILES)) {
      NodeFS.writeFileSync(NodePath.join(repoRoot, SLUG, name), content);
    }
    testGit(repoRoot, "init");
    testGit(repoRoot, "config", "user.name", "Echo Widget Repository");
    testGit(repoRoot, "config", "user.email", "echo-widgets@local");
    testGit(repoRoot, "add", "-A");
    testGit(repoRoot, "commit", "-m", "Existing widget");
    const existing = testGit(repoRoot, "rev-parse", "HEAD").toString().trim();

    const repo = new WidgetRepository(home);
    expect(repo.listSlugs()).toEqual([SLUG]);
    expect(repo.readFiles(SLUG)).toEqual(FILES);
    expect(repo.listHistory(SLUG).map((entry) => entry.commitSha)).toEqual([existing]);
    const changed = { ...FILES, "index.ts": "export default 2;\n" };
    const saved = repo.saveFiles(SLUG, changed, "Edit existing widget");
    expect(saved.commitSha).not.toBe(existing);
    expect(repo.restore(SLUG, existing).files).toEqual(FILES);
    expect(repo.listHistory(SLUG)).toHaveLength(3);
  });
});

describe("WidgetRepository text and failure handling", () => {
  it("refuses to restore a file that is not UTF-8 instead of corrupting it", () => {
    const repo = new WidgetRepository(tempDir("echo-widget-home-"));
    repo.saveFiles(SLUG, FILES, "v1");
    // A commit made outside Echo, holding bytes that no text decoding can keep.
    NodeFS.writeFileSync(
      NodePath.join(repo.repoRoot, SLUG, "data.ts"),
      Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0xfe, 0xc0, 0xaf]),
    );
    testGit(repo.repoRoot, "add", "-f", "--", SLUG);
    testGit(repo.repoRoot, "commit", "-m", "Raw bytes", "--", SLUG);
    const rawCommit = testGit(repo.repoRoot, "rev-parse", "HEAD").toString().trim();
    const current = repo.saveFiles(SLUG, FILES, "v2");

    expect(() => repo.restore(SLUG, rawCommit)).toThrow(
      /Widget file "data\.ts" at commit [0-9a-f]{7} is not valid UTF-8 and cannot be restored/,
    );
    expect(repo.readFiles(SLUG)).toEqual(FILES);
    expect(repo.listHistory(SLUG)[0]?.commitSha).toBe(current.commitSha);
    expect(testGit(repo.repoRoot, "status", "--porcelain").toString()).toBe("");
  });

  it("refuses to save text that is not valid Unicode, before anything is written", () => {
    const repo = new WidgetRepository(tempDir("echo-widget-home-"));
    expect(() => repo.saveFiles(SLUG, { ...FILES, "index.ts": "a\ud800b" }, "broken")).toThrow(
      /Widget file "index\.ts" is not valid Unicode text/,
    );
    expect(repo.listSlugs()).toEqual([]);
    repo.saveFiles(SLUG, FILES, "v1");
    expect(() => repo.saveFiles(SLUG, { ...FILES, "lib/format.ts": "\udc00" }, "broken")).toThrow(
      /not valid Unicode text/,
    );
    expect(repo.readFiles(SLUG)).toEqual(FILES);
    expect(repo.listHistory(SLUG)).toHaveLength(1);
  });

  it("reports a failed Git command by name, without its command line", () => {
    const repo = new WidgetRepository(tempDir("echo-widget-home-"));
    repo.saveFiles(SLUG, FILES, "v1");
    let failure: unknown;
    try {
      repo.restore(SLUG, "0".repeat(40));
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toMatch(/^Widget repository: git ls-tree failed/);
    expect(message).not.toMatch(/safe\.directory|hooksPath|Command failed/);
    expect(repo.readFiles(SLUG)).toEqual(FILES);
  });

  it("recovers from an index lock left by a stopped Git command, but respects a fresh one", () => {
    const repo = new WidgetRepository(tempDir("echo-widget-home-"));
    repo.saveFiles(SLUG, FILES, "v1");
    const lock = NodePath.join(repo.repoRoot, ".git", "index.lock");
    const changed = { ...FILES, "index.ts": "export default 2;\n" };

    NodeFS.writeFileSync(lock, "");
    expect(() => repo.saveFiles(SLUG, changed, "blocked")).toThrow(/Widget repository: git/);
    // The failed save left the previous files and history in place.
    expect(repo.readFiles(SLUG)).toEqual(FILES);
    expect(repo.listHistory(SLUG)).toHaveLength(1);
    expect(NodeFS.existsSync(lock)).toBe(true);

    const longAgo = 1_600_000_000; // Fixed timestamp in seconds, older than the recovery threshold.
    NodeFS.utimesSync(lock, longAgo, longAgo);
    repo.saveFiles(SLUG, changed, "v2");
    expect(NodeFS.existsSync(lock)).toBe(false);
    expect(repo.readFiles(SLUG)).toEqual(changed);
    expect(repo.listHistory(SLUG)).toHaveLength(2);
  });
});
