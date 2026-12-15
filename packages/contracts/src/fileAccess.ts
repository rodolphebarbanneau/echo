import * as Schema from "effect/Schema";

const protectedName =
  /^(?:\.git|\.ssh|\.gnupg|\.aws|\.t3|\.echo|\.npmrc|\.netrc|\.env(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:p12|p8|pem|key))$/iu;

// A linked folder can be a home directory or the provider's own folder.
// Match known login stores without excluding project instructions and skills.
const credentialFile =
  /(?:^|\/)(?:\.git-credentials|\.config\/git\/credentials|(?:\.config\/gh|github cli)\/hosts\.yml|\.codex\/auth\.json|\.claude\/\.credentials\.json|\.local\/share\/opencode\/auth\.json)$/iu;

export function isProjectCredentialFile(path: string, workspaceRoot = "") {
  // Only resolve dot segments in the machine's root. The requested path must
  // still pass the literal relative-path checks below.
  const root: string[] = [];
  for (const part of workspaceRoot.split(/[\\/]+/u)) {
    if (part === "..") root.pop();
    else if (part && part !== ".") root.push(part);
  }
  return credentialFile.test(root.join("/") + "/" + path.replace(/[\\/]+/gu, "/"));
}

// Project roots are native absolute paths and may come from a different OS.
export function isProtectedProjectRoot(root: string) {
  return root.split(/[\\/]/u).some((part) => protectedName.test(part));
}

// Use one portable, literal path grammar for grants and reads. In particular,
// never normalize a traversal, home expansion or alternate stream into a match.
export function isProjectFileLocation(value: unknown, workspaceRoot = ""): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    !/\p{Surrogate}/u.test(value) &&
    !isProjectCredentialFile(value, workspaceRoot) &&
    value
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          part !== "~" &&
          part === part.trim() &&
          !part.endsWith(".") &&
          !/[\\:*?"<>|\p{Cc}]/u.test(part) &&
          !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part) &&
          !protectedName.test(part),
      )
  );
}

export const FileLocation = Schema.Struct({
  kind: Schema.Literals(["file", "folder"]),
  path: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
});
export type FileLocation = typeof FileLocation.Type;

export const FileAccessSource = Schema.Literals(["default", "explicit"]);
export type FileAccessSource = typeof FileAccessSource.Type;

export const FileAccessPolicy = Schema.Struct({
  wholeProject: Schema.Boolean,
  locations: Schema.Array(FileLocation).check(Schema.isMaxLength(32)),
});
export type FileAccessPolicy = typeof FileAccessPolicy.Type;

export const ProjectAccess = Schema.Struct({
  projectCreatedAt: Schema.NullOr(Schema.String),
  workspaceRoot: Schema.NullOr(Schema.String),
  approvedRoot: Schema.NullOr(Schema.String),
  revision: Schema.NullOr(Schema.String),
  policy: FileAccessPolicy,
  source: Schema.optionalKey(FileAccessSource),
  user: Schema.Struct({
    canManage: Schema.Boolean,
    canReadFiles: Schema.Boolean,
    canOperate: Schema.Boolean,
  }),
  machine: Schema.Struct({
    connected: Schema.Boolean,
    canReadFiles: Schema.Boolean,
    canInspect: Schema.Boolean,
    fileReaderAvailable: Schema.Boolean,
  }),
  orchestrator: Schema.Struct({
    status: Schema.Literals([
      "available",
      "inaccessible",
      "not_associated",
      "absent",
      "unverifiable",
    ]),
    reason: Schema.String,
  }),
});
export type ProjectAccess = typeof ProjectAccess.Type;
