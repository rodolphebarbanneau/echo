// oxlint-disable effecttsgo/node-builtin-import -- Use actual filesystem identity and link behavior.
import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Os from "node:os";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { readVerifiedProjectFile, MAX_INSPECTION_FILE_BYTES } from "./projectFile.ts";

function workspace() {
  const home = Fs.realpathSync(Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-file-audit-")));
  onTestFinished(() => Fs.rmSync(home, { recursive: true, force: true }));
  const root = Path.join(home, "project");
  Fs.mkdirSync(root);
  const state = Path.join(root, "server");
  Fs.mkdirSync(state);
  Fs.writeFileSync(Path.join(state, "private.txt"), "private");
  const read = (file: string) =>
    readVerifiedProjectFile(root, file, [state, Path.join(home, "unused")]);
  return { root, read };
}

describe("verified project file reads", () => {
  it("reads exact text without creating missing folders or silently truncating", async () => {
    const { root, read } = workspace();
    const write = (name: string, text: string | Buffer) =>
      Fs.writeFileSync(Path.join(root, name), text);
    write("notes.md", "Δ 👋\r\n");
    write("nul-byte", "a\0b");
    write("invalid", Buffer.from([0xff, 0xff]));
    write("empty", "");
    write("too-large", "z".repeat(MAX_INSPECTION_FILE_BYTES + 1));
    expect(await read("notes.md")).toEqual({ status: "available", contents: "Δ 👋\r\n" });
    expect(await read("empty")).toEqual({ status: "available", contents: "" });
    expect(await read("missing/note.txt")).toMatchObject({ status: "absent" });
    expect(Fs.existsSync(Path.join(root, "missing"))).toBe(false);
    for (const file of ["nul-byte", "invalid", "too-large", "server/private.txt", "server"]) {
      expect(await read(file)).toMatchObject({ status: "inaccessible" });
    }
  });
  it.skipIf(process.platform === "win32")(
    "denies system paths before probing the filesystem",
    async () => {
      const { root, read } = workspace();
      for (const name of ["proc", "sys", "dev"]) {
        expect(
          await readVerifiedProjectFile(`/${name}/missing-project`, "notes.md", []),
        ).toMatchObject({
          status: "inaccessible",
        });
        Fs.mkdirSync(Path.join(root, name));
        Fs.writeFileSync(Path.join(root, name, "notes.md"), "ok");
        expect(await read(`${name}/notes.md`)).toEqual({ status: "available", contents: "ok" });
      }
    },
  );

  it("refuses junctions, hard links and protected names on every platform", async () => {
    const { root, read } = workspace();
    Fs.symlinkSync(Path.join(root, "server"), Path.join(root, "docs"), "junction");
    Fs.linkSync(Path.join(root, "server", "private.txt"), Path.join(root, "link"));
    for (const file of [
      "link",
      "docs/private.txt",
      "../a",
      "docs/./b",
      "a//b",
      "C:/temp/file",
      "\\\\machine\\dir",
      "~/key",
      "a\\b",
      "/secret",
      ".git/config",
      ".env.local",
      ".git-credentials",
      ".config/git/credentials",
      ".config/gh/hosts.yml",
      ".codex/auth.json",
      ".claude/.credentials.json",
      ".local/share/opencode/auth.json",
      "config:private",
      "a\u0000b",
      "COM1.txt",
      "./",
      "secret.key",
      "AUX.pdf",
    ]) {
      expect(await read(file), file).toMatchObject({ status: "inaccessible" });
    }
  });
  it("protects login files even when the provider folder itself is the Project", async () => {
    const { root, read } = workspace();
    const provider = Path.join(root, ".codex");
    Fs.mkdirSync(provider);
    Fs.writeFileSync(Path.join(provider, "auth.json"), "{}");
    Fs.writeFileSync(Path.join(provider, "AGENTS.md"), "Instructions");
    Fs.mkdirSync(Path.join(provider, "skills"));
    for (const folder of [provider, provider + "/.", provider + "/skills/.."]) {
      expect(await readVerifiedProjectFile(folder, "auth.json", [])).toMatchObject({
        status: "inaccessible",
      });
    }
    expect(await read(".codex/AGENTS.md")).toEqual({
      status: "available",
      contents: "Instructions",
    });
  });
  it("refuses a Project rooted within a protected folder", async () => {
    const { root } = workspace();
    for (const folder of [".git", ".SSH", ".env.local"]) {
      const nested = Path.join(root, folder, "nested");
      Fs.mkdirSync(nested, { recursive: true });
      Fs.writeFileSync(Path.join(nested, "notes.txt"), "private");
      expect(await readVerifiedProjectFile(nested, "notes.txt", [])).toMatchObject({
        status: "inaccessible",
      });
    }
  });

  it("rejects a workspace reached through a redirected ancestor", async () => {
    const { root } = workspace();
    const alias = Path.join(Path.dirname(root), "alias");
    Fs.symlinkSync(root, alias, "junction");
    expect(
      await readVerifiedProjectFile(Path.join(alias, "server"), "private.txt", []),
    ).toMatchObject({ status: "inaccessible" });
  });
});
