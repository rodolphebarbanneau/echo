/**
 * Offline Spaces upgrade. Run after installing the overlaid workspace and stopping Echo.
 * No widget code is evaluated. Dry runs use a disposable SQLite snapshot.
 */
import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import {
  ChangeFeed,
  LATEST_SCHEMA_VERSION,
  OrchestrationDatabase,
  OrchestrationStore,
  WidgetRepository,
  WidgetRunner,
  canonicalJson,
  sha256Hex,
  validateImportedFiles,
} from "../../.build/t3code/packages/echo-server/src/index.ts";
import { widgetFileDigests } from "../../.build/t3code/packages/echo-server/src/widgets/WidgetFiles.ts";

const { parseSync } = createRequire(new URL("../../.build/t3code/package.json", import.meta.url))(
  "vite-plus",
);
const originalStatusTemplate = "b89ecd301d575e8a3e801a457cfe2cd0bff149ce64d0a5d55c873ae554f8d8b7";

interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

function astNode(value: unknown): AstNode | null {
  return value && typeof value === "object" && "type" in value && typeof value.type === "string"
    ? (value as AstNode)
    : null;
}

function unwrap(raw: unknown) {
  let node = astNode(raw);
  while (
    node &&
    [
      "ChainExpression",
      "TSAsExpression",
      "TSNonNullExpression",
      "ParenthesizedExpression",
    ].includes(node.type)
  ) {
    node = astNode(node.expression);
  }
  return node;
}

function keyName(key: AstNode | null, computed: unknown): string | undefined {
  if (key?.type === "Literal" && typeof key.value === "string") return key.value;
  return !computed && key?.type === "Identifier" ? String(key.name) : undefined;
}

function isEchoApi(raw: unknown) {
  const expr = unwrap(raw);
  return (
    expr?.type === "MemberExpression" && keyName(astNode(expr.property), expr.computed) === "echo"
  );
}

function isEchoState(raw: unknown) {
  const expr = unwrap(raw);
  const call = expr?.type === "AwaitExpression" ? unwrap(expr.argument) : expr;
  const member = call?.type === "CallExpression" ? unwrap(call.callee) : null;
  return (
    member?.type === "MemberExpression" &&
    keyName(astNode(member.property), member.computed) === "getState" &&
    isEchoApi(member.object)
  );
}

function parseFile(filename: string, source: string): AstNode {
  const result = parseSync(filename, source);
  if (result.errors.length)
    throw new Error(filename + ": invalid source, review before migrating.");
  return result.program;
}

/** Edit syntax spans only. Preserve comments, user copy, local bindings and native projectId. */
export function migrateWidgetSource(filename: string, source: string): string {
  if (sha256Hex(source.replaceAll("\r\n", "\n")) === originalStatusTemplate) {
    return source.replaceAll("projects", "spaces").replace('"Projects"', '"Spaces"');
  }
  const edits: Array<{ start: number; end: number; value: string }> = [];
  const keys = new Map([
    ["echoProjectId", "spaceId"],
    ["t3ProjectId", "projectId"],
    ["targetProjectId", "targetSpaceId"],
  ]);
  const ambiguous = () => {
    throw new Error(
      filename +
        ": ambiguous SDK access. Use direct ctx.echo.spaces() or update this widget manually.",
    );
  };
  function visit(value: unknown, owner?: AstNode, container?: AstNode) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, owner, container);
      return;
    }
    const node = astNode(value);
    if (!node) return;
    if (
      node.type === "VariableDeclarator" &&
      astNode(node.id)?.type === "Identifier" &&
      (isEchoApi(node.init) || isEchoState(node.init)) &&
      /\bprojects\b/u.test(source)
    )
      ambiguous();
    const member = node.type === "MemberExpression";
    if (member || node.type === "Property" || node.type === "TSPropertySignature") {
      const key = astNode(member ? node.property : node.key);
      const name = keyName(key, node.computed);
      const receiver = member
        ? node.object
        : owner?.type === "ObjectPattern" && container?.type === "VariableDeclarator"
          ? container.init
          : null;
      const sdk = isEchoApi(receiver) || isEchoState(receiver);
      if (sdk && name === undefined) ambiguous();
      // Aliases and dynamic access need human review to distinguish a native Project collection.
      if (
        name === "projects" &&
        !sdk &&
        (member || owner?.type === "ObjectPattern") &&
        /\becho\b/u.test(source) &&
        (owner?.type === "CallExpression" ||
          /\bgetState\b/u.test(source) ||
          owner?.type === "ObjectPattern")
      )
        ambiguous();
      const replacement = name === "projects" && sdk ? "spaces" : keys.get(name ?? "");
      if (key && replacement) {
        if (
          Array.isArray(owner?.properties) &&
          owner.properties.some((entry) => {
            const field = astNode(entry);
            return (
              field && field !== node && keyName(astNode(field.key), field.computed) === replacement
            );
          })
        )
          ambiguous();
        edits.push({
          start: key.start,
          end: key.end,
          value: node.shorthand
            ? replacement + ": " + name
            : key.type === "Literal"
              ? JSON.stringify(replacement)
              : replacement,
        });
      }
    }
    for (const child of Object.values(node)) visit(child, node, owner);
  }
  visit(parseFile(filename, source));
  let result = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
  }
  if (edits.length) parseFile(filename, result);
  return result;
}

function assertDirectory(path: string) {
  if (!Fs.lstatSync(path).isDirectory()) throw new Error("Expected a regular directory at " + path);
}

function requireCleanRepo(path: string) {
  assertDirectory(path);
  assertDirectory(Path.join(path, ".git"));
  const status = execFileSync(
    "git",
    ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignored"],
    { cwd: path, encoding: "utf8", windowsHide: true },
  );
  if (status)
    throw new Error(
      "Local widget repository has uncommitted or ignored files. Review it before migrating.",
    );
  return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: path,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}

function planEdits(home: string, store: OrchestrationStore) {
  const path = Path.join(home, "widgets");
  if (!Fs.existsSync(path)) return [];
  requireCleanRepo(path);
  const repo = new WidgetRepository(home);
  return repo.listSlugs().flatMap((slug) => {
    const dir = Path.join(path, slug);
    for (const entry of Fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if ((!entry.isFile() && !entry.isDirectory()) || entry.name.toLowerCase() === ".git") {
        throw new Error("Unsupported widget entry in " + slug + ": " + entry.name);
      }
    }
    const files = repo.readFiles(slug);
    const widget = store.boards.getWidgetBySlug(slug);
    // Saving a widget commits its files first. A crash before the matching SQLite update
    // can otherwise make the second invocation report a successful no-op.
    if (widget?.kind === "custom" && widget.status !== "building") {
      const { codeDigest, manifestDigest } = widgetFileDigests(files);
      if (widget.codeDigest !== codeDigest || widget.manifestDigest !== manifestDigest) {
        throw new Error(
          "Widget source and database disagree. Review files and backups for " + slug,
        );
      }
    }
    const originalDigest = sha256Hex(canonicalJson(files));
    const changed: string[] = [];
    for (const [file, text] of Object.entries(files)) {
      if (text.includes("\0") || !Fs.readFileSync(Path.join(dir, file)).equals(Buffer.from(text))) {
        throw new Error("Unsupported binary file in " + slug + ": " + file);
      }
      if (!/\.[cm]?[jt]sx?$/iu.test(file)) continue;
      const next = migrateWidgetSource(slug + "/" + file, text);
      if (next === text) continue;
      files[file] = next;
      changed.push(file);
    }
    if (!changed.length) return [];
    if (validateImportedFiles(files).slug !== slug) {
      throw new Error("Widget ID does not match the repository directory: " + slug);
    }
    if (
      !widget ||
      widget.kind !== "custom" ||
      widget.status === "building" ||
      widget.status === "invalid"
    ) {
      throw new Error("Review unregistered, building or invalid widget before migrating: " + slug);
    }
    return [{ slug, files, changed, originalDigest }];
  });
}

function offlineRunner(database: OrchestrationDatabase, home: string) {
  const unavailable = async (): Promise<never> => {
    throw new Error("Widgets cannot run during migration.");
  };
  return new WidgetRunner(
    new OrchestrationStore(database, new ChangeFeed()),
    new WidgetRepository(home),
    { run: unavailable },
    { readEchoState: unavailable, readT3State: unavailable },
  );
}

function validateDatabase(db: DatabaseSync, expected?: number): number {
  const version = OrchestrationDatabase.schemaVersion(db);
  if (!version || (expected !== undefined && version !== expected)) {
    throw new Error("Unexpected Echo schema version. Check the original workspace.");
  }
  if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") {
    throw new Error("Echo database failed SQLite quick_check.");
  }
  if (db.prepare("PRAGMA foreign_key_check").get()) {
    throw new Error("Echo database contains invalid foreign key references.");
  }
  return version;
}

function stoppedHostLock(file: string) {
  const path = file + ".writer";
  const stat = Fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null; // Earlier installations predate the writer lock.
  if (!stat.isFile()) throw new Error("Expected a regular Echo writer lock file.");
  const lock = new DatabaseSync(path, { readOnly: true });
  try {
    lock.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;");
    return lock;
  } catch (cause) {
    lock.close();
    throw new Error("Stop the workspace host before migrating.", { cause });
  }
}

// Even a read-only SQLite connection can create -wal and -shm beside a closed
// WAL database. Copy the stopped database and recovery files before opening it.
// SQLite rebuilds the transient shared-memory index on the disposable copy.
function sourceFiles(file: string) {
  return ["", "-wal", "-journal", "-shm"].flatMap((suffix) => {
    const stat = Fs.lstatSync(file + suffix, { bigint: true, throwIfNoEntry: false });
    if (!stat && suffix) return [];
    if (!stat?.isFile())
      throw new Error("Expected an existing regular echo.sqlite" + suffix + " file.");
    if (suffix === "-shm") return [];
    return [{ suffix, identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs].join("/") }];
  });
}

async function saveBackup(home: string, snapshot: DatabaseSync, version: number) {
  const backups = Path.join(home, "backups");
  Fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
  assertDirectory(backups);
  const staging = Fs.mkdtempSync(Path.join(backups, ".partial-"));
  const target = Path.join(backups, "spaces-" + Path.basename(staging).slice(".partial-".length));
  try {
    const widgets = Path.join(home, "widgets");
    if (Fs.existsSync(widgets)) {
      const head = requireCleanRepo(widgets);
      const copy = Path.join(staging, "widgets");
      Fs.cpSync(widgets, copy, { recursive: true, verbatimSymlinks: true });
      if (requireCleanRepo(copy) !== head)
        throw new Error("Widget repository backup failed validation.");
    }
    const file = Path.join(staging, "echo.sqlite");
    await backup(snapshot, file);
    const saved = new DatabaseSync(file);
    try {
      validateDatabase(saved, version);
    } finally {
      saved.close();
    }
    // A killed process may leave a .partial- directory, never a published half-backup.
    Fs.renameSync(staging, target);
    return target;
  } catch (error) {
    Fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function migrateSpaces(home: string, apply = false) {
  if (!Path.isAbsolute(home))
    throw new Error("Supply an absolute path to the Echo home directory.");
  assertDirectory(home);
  const file = Path.join(home, "echo.sqlite");
  const temp = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-spaces-"));
  let lock: DatabaseSync | null = null;
  let snapshot: DatabaseSync | undefined;
  try {
    lock = stoppedHostLock(file);
    const before = sourceFiles(file);
    const snapshotFile = Path.join(temp, "source.sqlite");
    for (const { suffix } of before) {
      Fs.copyFileSync(file + suffix, snapshotFile + suffix, Fs.constants.COPYFILE_EXCL);
    }
    snapshot = new DatabaseSync(snapshotFile);
    const version = validateDatabase(snapshot);
    const copy = Path.join(temp, "echo.sqlite");
    await backup(snapshot, copy);

    // Exercise the real schema migration and inspect every affected file before touching live data.
    const preview = new OrchestrationDatabase(copy);
    let edits: ReturnType<typeof planEdits>;
    try {
      edits = planEdits(home, new OrchestrationStore(preview, new ChangeFeed()));
      validateDatabase(preview.db, LATEST_SCHEMA_VERSION);
    } finally {
      preview.close();
    }
    const planned = edits.map(({ slug, changed }) => ({ slug, changed }));
    const result = { from: version, to: LATEST_SCHEMA_VERSION, widgets: planned };
    if (!apply || (!edits.length && version === LATEST_SCHEMA_VERSION)) {
      return { ...result, backupPath: null };
    }

    const backupPath = await saveBackup(home, snapshot, version);
    const widgets = Path.join(home, "widgets");
    try {
      if (edits.length) {
        requireCleanRepo(widgets);
        const repo = new WidgetRepository(home);
        for (const { slug, originalDigest } of edits) {
          if (sha256Hex(canonicalJson(repo.readFiles(slug))) !== originalDigest) {
            throw new Error("Widget changed during migration: " + slug);
          }
        }
      }
      if (JSON.stringify(sourceFiles(file)) !== JSON.stringify(before)) {
        throw new Error("The workspace changed during migration. Stop the host and retry.");
      }
      lock?.close();
      const database = new OrchestrationDatabase(file);
      try {
        if (edits.length) {
          const runner = offlineRunner(database, home);
          for (const { slug, files } of edits) {
            runner.saveWidgetFiles({
              actor: "system:spaces-migration",
              slug,
              files,
              commitMessage: "Migrate " + slug + " to the Spaces widget API",
            });
          }
        }
        validateDatabase(database.db, LATEST_SCHEMA_VERSION);
      } finally {
        database.close();
      }
    } catch (error) {
      throw new Error("Migration failed. The complete pre-migration backup is at " + backupPath, {
        cause: error,
      });
    }
    return { ...result, backupPath };
  } finally {
    if (snapshot?.isOpen) snapshot.close();
    if (lock?.isOpen) lock.close();
    Fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      "echo-home": { type: "string" },
      "dry-run": { type: "boolean" },
      apply: { type: "boolean" },
    },
  });
  const home = values["echo-home"] ?? process.env.ECHO_HOME;
  if (!home || (values.apply && values["dry-run"])) {
    throw new Error(
      "Usage: node scripts/workspace/migrate-spaces.ts --echo-home <absolute path> [--dry-run | --apply]",
    );
  }
  const result = await migrateSpaces(home, values.apply === true);
  console.log(JSON.stringify({ mode: values.apply ? "apply" : "dry-run", ...result }, null, 2));
}
