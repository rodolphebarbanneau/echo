// oxlint-disable effecttsgo/node-builtin-import -- Synchronous startup and sync IPC must agree before the renderer connects.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { fromLenientJson } from "@t3tools/shared/schemaJson";

const AgentProfile = Schema.Literals(["system", "workspace"]);

export const HostSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  environmentId: Schema.String,
  primary: Schema.Boolean,
  // An absent choice is a pre-existing, workspace-local profile. Never switch its account on update.
  agentProfile: Schema.optionalKey(AgentProfile),
  running: Schema.Boolean,
  autoStart: Schema.Boolean,
  archived: Schema.Boolean,
  backupAt: Schema.NullOr(Schema.String),
});

export const HostStatusSchema = Schema.Struct({
  status: Schema.Literals(["ready", "unconfigured", "recovery"]),
  workerAutoStart: Schema.Boolean,
  hosts: Schema.Array(
    // Missing data and mismatched identities both prevent local service access.
    Schema.Struct({ ...HostSchema.fields, unavailable: Schema.optionalKey(Schema.Boolean) }),
  ),
});

export const HostActionSchema = Schema.Struct({
  kind: Schema.Literals([
    "create",
    "start",
    "stop",
    "rename",
    "autostart",
    "agentProfile",
    "workerAutostart",
    "backup",
    "restore",
    "delete",
    "unarchive",
    "repair",
  ]),
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  agentProfile: Schema.optionalKey(AgentProfile),
  confirmed: Schema.optionalKey(Schema.Boolean),
});

const RegistrySchema = Schema.Struct({
  version: Schema.Literal(1),
  workerEnabled: Schema.Boolean,
  workerAutoStart: Schema.Boolean,
  hosts: Schema.Array(HostSchema),
});
const decodeRegistry = Schema.decodeUnknownSync(Schema.fromJsonString(RegistrySchema));
const decodeLocalSettings = Schema.decodeUnknownSync(
  fromLenientJson(Schema.Struct({ localEnvironmentEnabled: Schema.optionalKey(Schema.Boolean) })),
);
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
export type Host = typeof HostSchema.Type;
export type HostAction = typeof HostActionSchema.Type;
export type Registry = typeof RegistrySchema.Type;

const filename = "echo-hosts.json";
const registryPath = (dir: string) => NodePath.join(dir, filename);
const mirrorPath = (dir: string) => NodePath.join(dir, filename + ".backup");
export const echoLocalRoleFilePath = (dir: string) => NodePath.join(dir, "echo-local-role.json");
const hostDirectory = (dir: string) => NodePath.join(dir, "echo-hosts");
const primaryId = "primary";

interface CachedRegistry {
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly raw: string;
  readonly stored: Registry;
  readonly names: ReadonlyMap<string, string>;
}
const storedCache = new Map<string, CachedRegistry>();
const MAX_STORED_CACHE_ENTRIES = 32;

function cacheStoredRegistry(
  dir: string,
  raw: string,
  stored: Registry,
  stat?: NodeFS.BigIntStats,
) {
  const info = stat ?? NodeFS.statSync(registryPath(dir), { throwIfNoEntry: false, bigint: true });
  if (!info) {
    storedCache.delete(dir);
    return undefined;
  }
  if (storedCache.size >= MAX_STORED_CACHE_ENTRIES && !storedCache.has(dir)) {
    storedCache.clear();
  }
  const names = new Map(stored.hosts.map((host) => [host.id, host.name]));
  const entry: CachedRegistry = {
    ino: info.ino,
    size: info.size,
    mtimeNs: info.mtimeNs,
    ctimeNs: info.ctimeNs,
    raw,
    stored,
    names,
  };
  storedCache.set(dir, entry);
  return entry;
}

function decodeStoredForRegistry(dir: string, raw: string, stat?: NodeFS.BigIntStats): Registry {
  const cached = storedCache.get(dir);
  if (cached && cached.raw === raw) {
    if (
      stat &&
      (cached.ino !== stat.ino ||
        cached.size !== stat.size ||
        cached.mtimeNs !== stat.mtimeNs ||
        cached.ctimeNs !== stat.ctimeNs)
    ) {
      cacheStoredRegistry(dir, raw, cached.stored, stat);
    }
    return cached.stored;
  }
  const stored = assertRegistry(decodeRegistry(raw));
  cacheStoredRegistry(dir, raw, stored, stat);
  return stored;
}

function readOptional(file: string): string | undefined {
  try {
    return NodeFS.readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

export function atomicWrite(file: string, value: string) {
  const tmp = file + "." + NodeCrypto.randomUUID() + ".tmp";
  try {
    NodeFS.writeFileSync(tmp, value, { flag: "wx", mode: 0o600, flush: true });
    NodeFS.renameSync(tmp, file);
  } finally {
    NodeFS.rmSync(tmp, { force: true });
  }
}

export function audit(dir: string, event: string, hostId?: string) {
  NodeFS.appendFileSync(
    NodePath.join(dir, "echo-infrastructure.ndjson"),
    JSON.stringify({ at: DateTime.formatIso(DateTime.nowUnsafe()), event, hostId }) + "\n",
    { mode: 0o600 },
  );
}

function cleanName(value: string | undefined) {
  const name = value?.trim();
  if (!name || name.length > 120 || /\p{Cc}/u.test(name)) {
    throw new Error("Enter a workspace name of up to 120 characters.");
  }
  return name;
}

function assertRegistry(registry: Registry): Registry {
  if (registry.workerAutoStart && !registry.workerEnabled) {
    throw new Error("Cannot start a disabled worker at login.");
  }
  const identities = new Set<string>();
  const ids = new Set<string>();
  for (const host of registry.hosts) {
    if (
      (host.primary
        ? host.id !== primaryId
        : !UUID.test(host.id) || host.id !== host.environmentId) ||
      !host.environmentId ||
      host.environmentId !== host.environmentId.trim() ||
      cleanName(host.name) !== host.name ||
      identities.has(host.environmentId) ||
      ids.has(host.id) ||
      (host.archived && host.running) ||
      (!host.running && host.autoStart) ||
      (host.primary && host.running && registry.workerEnabled) ||
      (host.backupAt !== null && !Number.isFinite(Date.parse(host.backupAt)))
    ) {
      throw new Error("The local workspace registry is inconsistent.");
    }
    ids.add(host.id);
    identities.add(host.environmentId);
  }
  return registry;
}

export function hostPaths(dir: string, host: Host) {
  if (host.primary ? host.id !== primaryId : !UUID.test(host.id)) {
    throw new Error("Invalid local workspace ID.");
  }
  const home = NodePath.join(hostDirectory(dir), host.id);
  const t3Home = host.primary ? NodePath.dirname(dir) : NodePath.join(home, "t3");
  const stateDir = host.primary ? dir : NodePath.join(t3Home, "userdata");
  let echoHome = NodePath.join(stateDir, "echo");
  if (host.primary && NodeFS.existsSync(NodePath.join(t3Home, "echo.sqlite"))) {
    if (NodeFS.existsSync(NodePath.join(echoHome, "echo.sqlite"))) {
      throw new Error("Multiple original workspace databases require recovery.");
    }
    echoHome = t3Home;
  }
  return {
    home,
    t3Home,
    stateDir,
    echoHome,
    identity: NodePath.join(stateDir, "environment-id"),
    database: NodePath.join(echoHome, "echo.sqlite"),
    backups: NodePath.join(home, "backups"),
  };
}

export const missingHomeMessage =
  "Workspace data is missing or belongs to a different environment. Restore its original folder before starting it.";

/**
 * "missing": a separate workspace lost its identity file or initialized database. Its entry stays
 * registered but is never started or re-seeded, since a new identity or empty database would pass
 * for the one devices were granted. A mismatched secondary identity is equally unavailable.
 * The original identity is shared with the desktop, so failure there stops all hosts.
 */
export function homeState(dir: string, host: Host): "ready" | "empty" | "missing" {
  const paths = hostPaths(dir, host);
  const identity = readOptional(paths.identity);
  if (identity?.trim() !== host.environmentId) {
    if (!host.primary) return "missing";
    throw new Error(
      "The local environment identity changed. Repair the workspace before starting it.",
    );
  }
  if (NodeFS.existsSync(paths.database)) return "ready";
  if (host.primary) throw new Error("The local workspace database is missing.");
  return NodeFS.existsSync(NodePath.join(paths.home, "initialized")) ? "missing" : "empty";
}

export const loginEnabled = (registry: Registry) =>
  registry.workerAutoStart || registry.hosts.some((host) => host.autoStart);

// Sign-in filters this process's launch set. A normal desktop launch still uses the saved
// preferences, including after another host was renamed or configured in the login session.
// A deferred launch belongs to the account choice that was active at sign-in.
type DeferredLaunches = Map<string, Host["agentProfile"]>;
const deferred = new Map<string, DeferredLaunches>();

function sessionView(dir: string, registry: Registry): Registry {
  const pending = deferred.get(dir);
  if (!pending) return registry;
  return {
    ...registry,
    workerEnabled: registry.workerEnabled && !pending.has("worker"),
    hosts: registry.hosts.map((host) =>
      pending.has(host.id) ? { ...host, running: false } : host,
    ),
  };
}

function launchSelection(dir: string, registry: Registry, atLogin: boolean) {
  if (atLogin) {
    const pending: DeferredLaunches = new Map();
    for (const host of registry.hosts) {
      if (host.running && !host.autoStart) pending.set(host.id, host.agentProfile);
    }
    if (registry.workerEnabled && !registry.workerAutoStart) pending.set("worker", undefined);
    if (pending.size) deferred.set(dir, pending);
  }
  return sessionView(dir, registry);
}

export function saveRegistry(dir: string, registry: Registry) {
  assertRegistry(registry);
  const pending = deferred.get(dir);
  const keep: DeferredLaunches = new Map();
  const hosts = registry.hosts.map((host) => {
    const missing = homeState(dir, host) === "missing";
    if (missing && host.running) throw new Error(missingHomeMessage);
    if (
      pending?.has(host.id) &&
      pending.get(host.id) === host.agentProfile &&
      !host.running &&
      !host.archived &&
      !missing &&
      !(host.primary && registry.workerEnabled)
    ) {
      keep.set(host.id, host.agentProfile);
      return { ...host, running: true };
    }
    return host;
  });
  if (pending?.has("worker") && !registry.workerEnabled && primaryRole(registry) !== "master") {
    keep.set("worker", undefined);
  }
  const saved = assertRegistry({
    ...registry,
    hosts,
    workerEnabled: registry.workerEnabled || keep.has("worker"),
  });
  const body = JSON.stringify(saved, null, 2) + "\n";
  // Write the repair copy first. An unwritable backup must never report a
  // failed change that has already switched on a service in the live registry.
  atomicWrite(mirrorPath(dir), body);
  atomicWrite(registryPath(dir), body);
  cacheStoredRegistry(dir, body, saved);
  if (keep.size) deferred.set(dir, keep);
  else deferred.delete(dir);
}

/** `stale` lists missing workspaces that the stored document still marks as running. */
function inspect(dir: string, raw: string, fromLiveRegistry = false) {
  const stored = fromLiveRegistry
    ? decodeStoredForRegistry(dir, raw)
    : assertRegistry(decodeRegistry(raw));
  const missing = new Set<string>();
  const stale: string[] = [];
  const hosts = stored.hosts.map((host) => {
    if (homeState(dir, host) !== "missing") return host;
    missing.add(host.id);
    if (!host.running) return host;
    stale.push(host.id);
    return { ...host, running: false, autoStart: false };
  });
  const registry: Registry = stale.length ? { ...stored, hosts } : stored;
  return { stored, registry, missing, stale };
}

function loadExisting(dir: string, raw: string, fromLiveRegistry = false): Registry {
  return inspect(dir, raw, fromLiveRegistry).registry;
}

function legacyRegistry(dir: string, repair: boolean): Registry {
  const raw = readOptional(echoLocalRoleFilePath(dir));
  const settings = readOptional(NodePath.join(dir, "desktop-settings.json"));
  const identity = readOptional(NodePath.join(dir, "environment-id"))?.trim();
  let master: boolean | undefined;
  if (raw !== undefined && !repair) {
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("localMasterEnabled" in parsed) ||
      typeof parsed.localMasterEnabled !== "boolean"
    ) {
      throw new Error("Local hosting preferences need repair.");
    }
    master = parsed.localMasterEnabled;
  }
  const enabled =
    !repair &&
    (settings === undefined || decodeLocalSettings(settings).localEnvironmentEnabled !== false);
  const original = NodePath.join(dir, "echo", "echo.sqlite");
  const custom = NodePath.join(NodePath.dirname(dir), "echo.sqlite");
  const hasMaster = NodeFS.existsSync(original) || NodeFS.existsSync(custom);
  if (
    (NodeFS.existsSync(original) && NodeFS.existsSync(custom)) ||
    (master === true && !hasMaster) ||
    (!identity && (hasMaster || NodeFS.existsSync(NodePath.join(dir, "statev2.sqlite"))))
  ) {
    throw new Error("A previous installation has incomplete or conflicting local data.");
  }
  return {
    version: 1,
    workerEnabled: enabled && (master === false || (!hasMaster && Boolean(identity))),
    workerAutoStart: false,
    hosts:
      hasMaster && identity
        ? [
            {
              id: primaryId,
              name: "My workspace",
              environmentId: identity,
              primary: true,
              running: enabled && master !== false,
              autoStart: false,
              archived: false,
              backupAt: null,
            },
          ]
        : [],
  };
}

/**
 * Run once after desktop settings load and before any launch or IPC. Never guess a role on parse
 * failure. `loginDisabled` runs when stopping a missing workspace leaves nothing to start at sign-in.
 */
export function initializeRegistry(
  dir: string,
  atLogin = false,
  loginDisabled: () => void = () => {},
): Registry | null {
  deferred.delete(dir);
  try {
    const current = readOptional(registryPath(dir));
    if (current !== undefined) {
      const { stored, registry, stale } = inspect(dir, current, true);
      try {
        // Record the stop, so a folder that returns later waits for an explicit start.
        if (stale.length) saveRegistry(dir, registry);
        for (const id of stale) audit(dir, "unavailable", id);
        if (loginEnabled(stored) && !loginEnabled(registry)) loginDisabled();
      } catch {
        // Every read derives the same stopped view, so a failed write must not block other hosts.
      }
      return launchSelection(dir, registry, atLogin);
    }
    if (
      NodeFS.existsSync(mirrorPath(dir)) ||
      NodeFS.existsSync(hostDirectory(dir)) ||
      NodeFS.existsSync(NodePath.join(dir, "echo-infrastructure.ndjson"))
    )
      return null;
    const registry = legacyRegistry(dir, false);
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const old = echoLocalRoleFilePath(dir);
    const oldRole = readOptional(old);
    if (oldRole !== undefined) atomicWrite(old + ".backup", oldRole);
    saveRegistry(dir, registry);
    if (oldRole !== undefined) NodeFS.rmSync(old);
    audit(dir, registry.hosts.length || registry.workerEnabled ? "migrated" : "initialized");
    return launchSelection(dir, registry, atLogin);
  } catch {
    storedCache.delete(dir);
    return null;
  }
}

export function readRegistry(dir: string): Registry | null {
  try {
    return sessionView(
      dir,
      loadExisting(dir, NodeFS.readFileSync(registryPath(dir), "utf8"), true),
    );
  } catch {
    storedCache.delete(dir);
    return null;
  }
}

/** Verify one host against the live registry and its home folder without checking unrelated siblings. */
export function readVerifiedHost(dir: string, id: string): Host | undefined {
  try {
    const stored = decodeStoredForRegistry(dir, NodeFS.readFileSync(registryPath(dir), "utf8"));
    const primary = stored.hosts.find((host) => host.primary);
    if (primary) homeState(dir, primary);
    const target = stored.hosts.find((host) => host.id === id);
    if (!target) return undefined;
    const verified =
      !target.primary && homeState(dir, target) === "missing"
        ? { ...target, running: false, autoStart: false }
        : target;
    return deferred.get(dir)?.has(verified.id) ? { ...verified, running: false } : verified;
  } catch {
    storedCache.delete(dir);
    return undefined;
  }
}

/** Stat-checked name lookup for sync IPC labels without re-reading every host folder. */
export function readHostName(dir: string, id: string): string | undefined {
  const file = registryPath(dir);
  const stat = NodeFS.statSync(file, { throwIfNoEntry: false, bigint: true });
  if (!stat) {
    storedCache.delete(dir);
    return undefined;
  }
  const cached = storedCache.get(dir);
  if (
    cached &&
    cached.ino === stat.ino &&
    cached.size === stat.size &&
    cached.mtimeNs === stat.mtimeNs &&
    cached.ctimeNs === stat.ctimeNs
  ) {
    return cached.names.get(id);
  }
  try {
    const stored = decodeStoredForRegistry(dir, NodeFS.readFileSync(file, "utf8"), stat);
    return storedCache.get(dir)?.names.get(id) ?? stored.hosts.find((host) => host.id === id)?.name;
  } catch {
    storedCache.delete(dir);
    return undefined;
  }
}

export function repairRegistry(dir: string) {
  const previous = readOptional(registryPath(dir));
  const mirror = readOptional(mirrorPath(dir));
  if (previous !== undefined) {
    let version: unknown;
    try {
      version = JSON.parse(previous)?.version;
    } catch {
      /* Damaged document, preserve it below. */
    }
    if (typeof version === "number" && version > 1)
      throw new Error("Upgrade Echo to open this profile.");
    // Name the preserved copy after its content, so a retried repair never piles up duplicates.
    const digest = NodeCrypto.createHash("sha256").update(previous).digest("hex").slice(0, 32);
    atomicWrite(registryPath(dir) + ".damaged-" + digest, previous);
  }
  if (mirror === undefined && NodeFS.existsSync(hostDirectory(dir))) {
    throw new Error("Restore the local registry backup before continuing.");
  }
  // Recovery never enables a service, even when the backup says it used to run.
  const recovered = mirror !== undefined ? loadExisting(dir, mirror) : legacyRegistry(dir, true);
  const registry = {
    ...recovered,
    workerEnabled: false,
    workerAutoStart: false,
    hosts: recovered.hosts.map((host) => ({ ...host, running: false, autoStart: false })),
  };
  deferred.delete(dir);
  saveRegistry(dir, registry);
  audit(dir, "repaired");
  return registry;
}

export function hostStatus(dir: string): typeof HostStatusSchema.Type {
  try {
    const { registry: stored, missing } = inspect(
      dir,
      NodeFS.readFileSync(registryPath(dir), "utf8"),
      true,
    );
    const registry = sessionView(dir, stored);
    return {
      status: registry.hosts.length || registry.workerEnabled ? "ready" : "unconfigured",
      workerAutoStart: registry.workerAutoStart,
      hosts: registry.hosts.map((host) =>
        missing.has(host.id) ? { ...host, unavailable: true } : host,
      ),
    };
  } catch {
    storedCache.delete(dir);
    return { status: "recovery", workerAutoStart: false, hosts: [] };
  }
}

export function requireRegistry(dir: string): Registry {
  const registry = readRegistry(dir);
  if (!registry) throw new Error("Repair the local workspace registry before changing hosting.");
  return registry;
}

export function primaryRole(registry: Registry | null): "master" | "worker" | "off" {
  if (registry?.hosts.some((host) => host.primary && host.running)) return "master";
  return registry?.workerEnabled ? "worker" : "off";
}

export function readLocalEchoMasterEnabledSync(dir: string) {
  return primaryRole(readRegistry(dir)) === "master";
}

export function primaryLaunchEnvironment(dir: string) {
  const master = readRegistry(dir)?.hosts.find((host) => host.primary && host.running);
  if (!master) return { ECHO_ENABLED: "0" };
  return {
    ECHO_ENABLED: "1",
    ECHO_HOME: hostPaths(dir, master).echoHome,
    ECHO_MASTER_NAME: master.name,
  };
}

export function withWorker(registry: Registry, enabled: boolean): Registry {
  if (primaryRole(registry) === "master") {
    throw new Error("Stop hosting the original workspace before changing this environment.");
  }
  return {
    ...registry,
    workerEnabled: enabled,
    workerAutoStart: enabled && registry.workerAutoStart,
  };
}

/** Seed the native identity before launch. A retry of the same request resumes the same host. */
export function createHost(dir: string, action: HostAction): Host {
  const registry = requireRegistry(dir);
  const id = action.id ?? NodeCrypto.randomUUID();
  if (!UUID.test(id)) throw new Error("Invalid local workspace ID.");
  const name = cleanName(action.name);
  const existing = registry.hosts.find((host) => host.environmentId === id);
  if (existing) {
    if (
      existing.archived ||
      existing.primary ||
      existing.name !== name ||
      (action.agentProfile !== undefined &&
        action.agentProfile !== (existing.agentProfile ?? "workspace"))
    ) {
      throw new Error("This workspace identity is already in use.");
    }
    // A retry must never seed a new identity or database under a registered one.
    if (homeState(dir, existing) === "missing") throw new Error(missingHomeMessage);
    return existing;
  }
  const host: Host = {
    id,
    environmentId: id,
    name,
    primary: false,
    agentProfile: action.agentProfile ?? "workspace",
    running: true,
    autoStart: false,
    archived: false,
    backupAt: null,
  };
  const paths = hostPaths(dir, host);
  NodeFS.mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  const recorded = readOptional(paths.identity);
  if (recorded === undefined) {
    if (NodeFS.readdirSync(paths.stateDir).length)
      throw new Error("Existing data requires recovery.");
    NodeFS.writeFileSync(paths.identity, id + "\n", { flag: "wx", mode: 0o600, flush: true });
  } else if (recorded.trim() !== id || NodeFS.existsSync(paths.database)) {
    throw new Error("Existing data requires recovery.");
  }
  saveRegistry(dir, { ...registry, hosts: [...registry.hosts, host] });
  audit(dir, "created", host.id);
  return host;
}

export function updateHost(host: Host, action: HostAction): Host {
  if (host.archived && action.kind !== "unarchive") {
    throw new Error("Recover the archived workspace before changing it.");
  }
  switch (action.kind) {
    case "start":
      return { ...host, running: true };
    case "stop":
      if (!action.confirmed) throw new Error("Confirm stopping work on this host.");
      return { ...host, running: false, autoStart: false };
    case "autostart":
      if (typeof action.enabled !== "boolean" || !host.running)
        throw new Error("Start the host first.");
      return { ...host, autoStart: action.enabled };
    case "agentProfile":
      if (host.primary) throw new Error("The original host uses this computer’s agent profiles.");
      if (host.running) throw new Error("Stop the workspace before changing agent profiles.");
      if (!action.confirmed || !action.agentProfile)
        throw new Error("Confirm the agent profile change.");
      return { ...host, agentProfile: action.agentProfile };
    case "rename":
      return { ...host, name: cleanName(action.name) };
    case "unarchive":
      return { ...host, archived: false };
    case "backup":
    case "restore":
    case "delete":
      if (host.running) throw new Error("Stop the workspace before continuing.");
      if (action.kind !== "backup" && !action.confirmed) throw new Error("Confirmation required.");
      if (action.kind === "delete" && action.name !== host.name)
        throw new Error("Enter the workspace name to confirm.");
      if (action.kind === "restore" && !host.backupAt)
        throw new Error("This workspace has no backup.");
      return action.kind === "delete" ? { ...host, archived: true } : host;
    default:
      throw new Error("Unknown host operation.");
  }
}
