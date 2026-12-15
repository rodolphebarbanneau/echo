// oxlint-disable effecttsgo/node-builtin-import -- Subprocess isolation requires native pipes, executable paths and process termination.
// oxlint-disable effecttsgo/global-timers -- Native kill deadlines must outlive a hung widget subprocess and cancel pending requests.
import { epochMillis } from "../time.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import * as Schema from "effect/Schema";
import {
  ActionStatus,
  WIDGET_LIMITS,
  WidgetUiNode as WidgetUiNodeSchema,
  countWidgetTreeNodes,
  type WidgetCapabilities,
  type WidgetManifest,
  type WidgetSize,
  type WidgetUiNode,
} from "@echo/contracts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);
const isActionStatus = Schema.is(ActionStatus);
const decodeWidgetUiNode = Schema.decodeUnknownSync(WidgetUiNodeSchema);

const SAFE_EXEC_ENV_KEYS = new Set([
  "PATH",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "WINDIR",
  "TMP",
  "TEMP",
  "HOME",
  "LANG",
  "LC_ALL",
]);

const MINIMAL_CHILD_ENV_KEYS = new Set(["PATH", "SYSTEMROOT", "COMSPEC", "WINDIR"]);

/**
 * Builds a scrubbed environment containing ONLY safe OS plumbing variables
 * (never user secrets, API keys, tokens, or Echo/T3 credentials).
 */
export function buildScrubbedSafeEnv(
  sourceEnv: Readonly<Record<string, string | undefined>> = NodeProcess.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (SAFE_EXEC_ENV_KEYS.has(key.toUpperCase())) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Minimal OS environment for spawning the sandboxed child Node runtime
 * so Windows crypto/DNS initialization succeeds while leaking zero secrets.
 * Always sets `ELECTRON_RUN_AS_NODE=1` so packaged Echo Desktop (`process.execPath` = Echo.exe / Electron)
 * runs the sandbox harness in headless Node mode instead of booting a second Electron GUI instance
 * that trips the single-instance lock and exits with code 130.
 */
export function buildMinimalChildEnv(
  sourceEnv: Readonly<Record<string, string | undefined>> = NodeProcess.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (MINIMAL_CHILD_ENV_KEYS.has(key.toUpperCase())) {
      out[key] = value;
    }
  }
  out.ELECTRON_RUN_AS_NODE = "1";
  return out;
}

export interface WidgetHostBridge {
  /** Omit the projection only for the SDK's explicit getState call. */
  readonly readEchoState: (
    collection?: "spaces" | "goals" | "checks" | "actions" | "environments",
    actionStatus?: ActionStatus,
  ) => Promise<Record<string, unknown>>;
  readonly readT3State: () => Promise<Record<string, unknown>>;
  readonly callMcpTool?: (
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
}

export interface WidgetExecutionRequest {
  /** Host-only cancellation for scheduled refreshes. Never passed to widget code. */
  readonly signal?: AbortSignal;
  readonly slug: string;
  readonly files: Readonly<Record<string, string>>;
  readonly manifest: WidgetManifest;
  readonly approvedCapabilities: WidgetCapabilities;
  readonly size: WidgetSize;
  readonly config: Readonly<Record<string, unknown>>;
  readonly bridge: WidgetHostBridge;
}

export interface WidgetExecutionResult {
  readonly data: unknown;
  readonly tree: WidgetUiNode;
  readonly durationMs: number;
}

/**
 * Swappable sandbox interface for executing custom Echo widgets.
 */
export interface WidgetSandbox {
  readonly run: (request: WidgetExecutionRequest) => Promise<WidgetExecutionResult>;
}

/** A public address that a hostname was resolved to and checked against the SSRF rules. */
export interface PinnedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface WidgetHttpResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly text: string;
}

export interface SubprocessWidgetSandboxOptions {
  readonly scratchDir?: string;
  readonly execPath?: string;
  /**
   * Replaces the default HTTP client. `target.addresses` are the addresses that passed the SSRF
   * check; connect to those instead of resolving the hostname a second time.
   */
  readonly httpFetcher?: (
    url: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    target: { readonly addresses: ReadonlyArray<PinnedAddress> },
  ) => Promise<WidgetHttpResponse>;
  /** Receives host-side failures whose details are withheld from the widget. */
  readonly onHostError?: (info: {
    readonly slug: string;
    readonly method: string;
    readonly error: unknown;
  }) => void;
}

/**
 * An error whose message is written for the widget. Every other failure in a host call is
 * replaced by a fixed message, so host paths, stack traces and service details stay on the host.
 */
export class WidgetHostCallError extends Schema.TaggedError<WidgetHostCallError>()(
  "WidgetHostCallError",
  { message: Schema.String },
) {}

/** A URL that the widget HTTP policy refused. `reason` lets callers choose what to disclose. */
export class WidgetUrlPolicyError extends Schema.TaggedError<WidgetUrlPolicyError>()(
  "WidgetUrlPolicyError",
  { reason: Schema.Literals(["invalid", "undeclared", "blocked", "dns"]), message: Schema.String },
) {}

const isWidgetUrlPolicyError = Schema.is(WidgetUrlPolicyError);
const isWidgetHostCallError = Schema.is(WidgetHostCallError);

function isPrivateOrLoopbackIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function parseIpv6Groups(ip: string): ReadonlyArray<number> | null {
  const lower = ip.toLowerCase();
  const doubleColonParts = lower.split("::");
  if (doubleColonParts.length > 2) return null;

  const expandPart = (part: string): Array<number> | null => {
    if (part.length === 0) return [];
    const tokens = part.split(":");
    const out: Array<number> = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.includes(".")) {
        if (i !== tokens.length - 1 || !NodeNet.isIPv4(token)) return null;
        const octets = token.split(".").map(Number);
        out.push((((octets[0] ?? 0) << 8) | (octets[1] ?? 0)) & 0xffff);
        out.push((((octets[2] ?? 0) << 8) | (octets[3] ?? 0)) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  const left = expandPart(doubleColonParts[0]!);
  if (!left) return null;
  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = expandPart(doubleColonParts[1]!);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Checks whether an IPv4 or IPv6 address is loopback, private, link-local, or reserved (SSRF protection).
 */
export function isPrivateOrLoopbackIp(ip: string): boolean {
  const clean =
    ip
      .trim()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? "";
  if (NodeNet.isIPv4(clean)) {
    return isPrivateOrLoopbackIpv4(clean);
  }
  if (NodeNet.isIPv6(clean)) {
    const groups = parseIpv6Groups(clean);
    if (!groups) return true;
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
    // Unspecified :: (0:0:0:0:0:0:0:0)
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0 &&
      g6 === 0 &&
      g7 === 0
    ) {
      return true;
    }
    // Loopback ::1 (0:0:0:0:0:0:0:1)
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0 &&
      g6 === 0 &&
      g7 === 1
    ) {
      return true;
    }
    // IPv4-mapped ::ffff:0:0/96 and IPv4-compatible ::/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
      const embedded = `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
      return isPrivateOrLoopbackIpv4(embedded);
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      const embedded = `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
      return isPrivateOrLoopbackIpv4(embedded);
    }
    // Unique local address fc00::/7
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10 (fe80..febf)
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // Deprecated site-local fec0::/10
    if ((g0 & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((g0 & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export type WidgetDnsLookup = (
  hostname: string,
) => Promise<ReadonlyArray<{ readonly address: string; readonly family: number }>>;

const defaultDnsLookup: WidgetDnsLookup = (hostname) =>
  NodeDnsPromises.lookup(hostname, { all: true });

const MAX_PINNED_ADDRESSES = 8;

/**
 * Checks a URL against the approved origins and the SSRF rules, and returns the addresses that
 * passed. Connect to those addresses: resolving the hostname again would let a DNS answer that
 * changes between the check and the request reach a private address.
 */
export async function resolveAllowedHttpTarget(
  rawUrl: string,
  allowedOrigins: ReadonlyArray<string>,
  lookup: WidgetDnsLookup = defaultDnsLookup,
): Promise<{ readonly url: URL; readonly addresses: ReadonlyArray<PinnedAddress> }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WidgetUrlPolicyError({ reason: "invalid", message: `Invalid HTTP URL: ${rawUrl}` });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new WidgetUrlPolicyError({
      reason: "invalid",
      message: `Unsupported URL protocol: ${parsed.protocol}`,
    });
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new WidgetUrlPolicyError({
      reason: "invalid",
      message: "HTTP URLs must not contain credentials.",
    });
  }
  const allowed = allowedOrigins.some((entry) => {
    try {
      const a = new URL(entry);
      if (a.origin !== parsed.origin) return false;
      if (a.pathname === "/") return true;
      const prefix = a.pathname.endsWith("/") ? a.pathname : `${a.pathname}/`;
      return parsed.pathname === a.pathname || parsed.pathname.startsWith(prefix);
    } catch {
      return false;
    }
  });
  if (!allowed) {
    throw new WidgetUrlPolicyError({
      reason: "undeclared",
      message: `HTTP request to "${parsed.origin}" is not declared in approved capabilities.http.`,
    });
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  const dnsName = hostname.replace(/\.$/u, "").toLowerCase();
  if (dnsName === "localhost" || dnsName.endsWith(".localhost") || dnsName.endsWith(".local")) {
    throw new WidgetUrlPolicyError({
      reason: "blocked",
      message: `SSRF protection blocked loopback/local host: ${hostname}`,
    });
  }
  const literalFamily = NodeNet.isIP(hostname);
  if (literalFamily !== 0) {
    if (isPrivateOrLoopbackIp(hostname)) {
      throw new WidgetUrlPolicyError({
        reason: "blocked",
        message: `SSRF protection blocked private/loopback IP: ${hostname}`,
      });
    }
    return { url: parsed, addresses: [{ address: hostname, family: literalFamily === 6 ? 6 : 4 }] };
  }
  let records: ReadonlyArray<{ readonly address: string; readonly family: number }>;
  try {
    records = await lookup(hostname);
  } catch {
    throw new WidgetUrlPolicyError({ reason: "dns", message: `DNS lookup failed for ${hostname}` });
  }
  if (records.length === 0) {
    throw new WidgetUrlPolicyError({
      reason: "dns",
      message: `DNS lookup returned no addresses for ${hostname}`,
    });
  }
  const addresses: Array<PinnedAddress> = [];
  for (const record of records) {
    // Every answer must be public. A single private answer could be the one that gets used.
    if (NodeNet.isIP(record.address) === 0 || isPrivateOrLoopbackIp(record.address)) {
      throw new WidgetUrlPolicyError({
        reason: "blocked",
        message: `SSRF protection blocked "${hostname}" resolving to private/loopback IP ${record.address}.`,
      });
    }
    if (addresses.length < MAX_PINNED_ADDRESSES) {
      addresses.push({ address: record.address, family: NodeNet.isIPv6(record.address) ? 6 : 4 });
    }
  }
  return { url: parsed, addresses };
}

/**
 * Validates that a URL is allowlisted by manifest capabilities AND does not resolve to private/loopback IPs (SSRF block).
 */
export async function assertAllowedHttpUrl(
  rawUrl: string,
  allowedOrigins: ReadonlyArray<string>,
): Promise<URL> {
  return (await resolveAllowedHttpTarget(rawUrl, allowedOrigins)).url;
}

/** Request headers that would change where a request goes or how its body is framed. */
const FORBIDDEN_REQUEST_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const MAX_REQUEST_HEADERS = 32;
const MAX_REQUEST_HEADER_VALUE_CHARS = 8 * 1024;

/** Accepts only plain string headers that cannot redirect or reframe the request. */
export function sanitizeWidgetRequestHeaders(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new WidgetHostCallError({ message: "HTTP headers must be an object of string values." });
  }
  const out: Record<string, string> = Object.create(null);
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_REQUEST_HEADERS) {
    throw new WidgetHostCallError({
      message: `At most ${MAX_REQUEST_HEADERS} HTTP headers are allowed.`,
    });
  }
  for (const [rawName, value] of entries) {
    const name = rawName.toLowerCase();
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/u.test(name)) {
      throw new WidgetHostCallError({ message: "Invalid HTTP header name." });
    }
    if (FORBIDDEN_REQUEST_HEADERS.has(name)) {
      throw new WidgetHostCallError({
        message: `HTTP header "${name}" cannot be set by a widget.`,
      });
    }
    if (
      typeof value !== "string" ||
      value.length > MAX_REQUEST_HEADER_VALUE_CHARS ||
      /[\0\r\n]/u.test(value)
    ) {
      throw new WidgetHostCallError({ message: `Invalid value for HTTP header "${name}".` });
    }
    out[name] = value;
  }
  return out;
}

/**
 * GETs a URL over a connection to one of the already-checked addresses. The hostname is still
 * used for TLS, so certificates are verified against it. Redirects are refused and the decoded
 * body is capped while it streams, so an oversized response is never held in memory.
 */
export function fetchPinnedHttp(
  url: URL,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
  addresses: ReadonlyArray<PinnedAddress>,
  maxBytes: number = WIDGET_LIMITS.dataBytes,
): Promise<WidgetHttpResponse> {
  return new Promise<WidgetHttpResponse>((resolve, reject) => {
    if (addresses.length === 0) {
      reject(new WidgetHostCallError({ message: "HTTP request has no permitted address." }));
      return;
    }
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const pinnedLookup = (
      _hostname: string,
      options: unknown,
      callback?: (...args: Array<unknown>) => void,
    ) => {
      const done = typeof options === "function" ? (options as typeof callback) : callback;
      const wantsAll =
        typeof options === "object" &&
        options !== null &&
        (options as { all?: boolean }).all === true;
      if (wantsAll)
        done?.(
          null,
          addresses.map((entry) => ({ ...entry })),
        );
      else done?.(null, addresses[0]!.address, addresses[0]!.family);
    };
    const request = (url.protocol === "https:" ? NodeHttps : NodeHttp).request(
      url,
      {
        method: "GET",
        agent: false,
        signal,
        lookup: pinnedLookup as NodeNet.LookupFunction,
        headers: {
          accept: "*/*",
          "user-agent": "node",
          ...headers,
          "accept-encoding": "gzip, deflate, br",
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const fail = (error: Error) => {
          request.destroy();
          settle(() => reject(error));
        };
        if (status >= 300 && status < 400) {
          fail(new WidgetHostCallError({ message: "HTTP redirects are not followed." }));
          return;
        }
        const encoding = String(response.headers["content-encoding"] ?? "identity")
          .trim()
          .toLowerCase();
        let body: NodeJS.ReadableStream = response;
        if (encoding === "gzip" || encoding === "x-gzip")
          body = response.pipe(NodeZlib.createGunzip());
        else if (encoding === "deflate") body = response.pipe(NodeZlib.createInflate());
        else if (encoding === "br") body = response.pipe(NodeZlib.createBrotliDecompress());
        else if (encoding !== "identity" && encoding !== "") {
          fail(
            new WidgetHostCallError({
              message: "HTTP response used an unsupported content encoding.",
            }),
          );
          return;
        }
        const chunks: Array<Buffer> = [];
        let total = 0;
        body.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            fail(new WidgetHostCallError({ message: "HTTP response exceeded widget data limit." }));
            return;
          }
          chunks.push(chunk);
        });
        body.on("error", (error: Error) => fail(error));
        response.on("error", (error: Error) => fail(error));
        body.on("end", () =>
          settle(() =>
            resolve({
              status,
              ok: status >= 200 && status < 300,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          ),
        );
      },
    );
    request.on("error", (error) => settle(() => reject(error)));
    request.end();
  });
}

const MAX_CHILD_STDOUT_BUFFER_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_CHILD_STDERR_BYTES = 64 * 1024; // 64 KB
/** Host calls one widget run may make in total, and how many the host serves at once. */
const MAX_HOST_CALLS_PER_RUN = 256;
const MAX_CONCURRENT_HOST_CALLS = 8;
const MAX_HOST_CALL_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_QUEUED_HOST_CALL_CHARS = 1024 * 1024;
const MAX_WIDGET_ERROR_CHARS = 4_000;
const HTTP_TIMEOUT_MS = 5_000;

/**
 * Flags for the child runtime. `--permission` denies filesystem, subprocess, worker, native
 * addon, WASI and inspector access (and network access on runtimes whose permission model covers
 * it). Nothing is allowed back: the only file the child may read is its own entry script. The
 * harness checks these at startup and refuses to run a widget if any of them is not in force.
 */
export const WIDGET_SANDBOX_NODE_FLAGS: ReadonlyArray<string> = [
  "--permission",
  "--disallow-code-generation-from-strings",
  "--no-addons",
  "--max-old-space-size=32",
  "--disable-warning=ExperimentalWarning",
];

/** Bumped whenever the lockdown the harness reports changes meaning. */
const SANDBOX_LOCKDOWN_VERSION = 1;

/**
 * Source evaluated inside the widget realm before any widget code runs.
 *
 * The realm never receives a host function or a host object. The harness reaches it through three
 * functions that this source creates (`arm`, `enter`, `collect`), and they take and return
 * strings only. That is the guard on every bridge: a host call that throws, a stack overflow at
 * the boundary or a hostile getter cannot put a host value in front of widget code, because no
 * host value is reachable from here. Widget host calls are queued as JSON text and picked up by
 * the harness after the realm has gone idle.
 */
const IN_REALM_BOOTSTRAP_SOURCE = `(function() {
  "use strict";
  const _ObjectFreeze = Object.freeze;
  const _ObjectCreate = Object.create;
  const _PromiseCtor = Promise;
  const _PromiseResolve = Promise.resolve.bind(Promise);
  const _PromiseThen = Promise.prototype.then;
  const _JSONParse = JSON.parse;
  const _JSONStringify = JSON.stringify;
  const _MapCtor = Map;
  const _MapGet = Map.prototype.get;
  const _MapSet = Map.prototype.set;
  const _MapDelete = Map.prototype.delete;
  const _ErrorCtor = Error;
  const _String = String;
  const _Number = Number;
  const _MathMax = Math.max;
  const _MathMin = Math.min;
  const _ArrayFrom = Array.from;

  const MAX_HOST_CALLS = ${MAX_HOST_CALLS_PER_RUN};
  const pendingRpc = new _MapCtor();
  let nextRpcId = 0;
  let outbox = "";

  function extractErrorMessage(err) {
    try {
      if (err && typeof err === "object" && typeof err.message === "string") {
        return err.message;
      }
      return _String(err);
    } catch {
      return "Widget execution error";
    }
  }

  // Queues a request for the harness. Nothing is called on the host from here.
  function hostCall(method, params) {
    return new _PromiseCtor((resolve, reject) => {
      if (nextRpcId >= MAX_HOST_CALLS) {
        reject(new _ErrorCtor("Widget exceeded the limit of " + MAX_HOST_CALLS + " host calls per refresh."));
        return;
      }
      const id = nextRpcId + 1;
      let reqJson;
      try {
        reqJson = _JSONStringify({ id, method: _String(method), params: params ?? {} });
      } catch (serErr) {
        reject(new _ErrorCtor(extractErrorMessage(serErr)));
        return;
      }
      if (typeof reqJson !== "string") {
        reject(new _ErrorCtor("Host call arguments could not be serialized."));
        return;
      }
      nextRpcId = id;
      _MapSet.call(pendingRpc, id, { resolve, reject });
      outbox = outbox === "" ? reqJson : outbox + "," + reqJson;
    });
  }

  function deliverRpc(cmd) {
    const id = cmd.id;
    if (typeof id !== "number") return;
    const entry = _MapGet.call(pendingRpc, id);
    if (!entry) return;
    _MapDelete.call(pendingRpc, id);
    if (cmd.ok === true) {
      entry.resolve(cmd.value);
    } else {
      entry.reject(
        new _ErrorCtor(typeof cmd.error === "string" && cmd.error.length > 0 ? cmd.error : "Host call failed."),
      );
    }
  }

  function assertSafeHttpUrl(url) {
    if (typeof url !== "string") {
      throw new _ErrorCtor("Widget URL must be a string.");
    }
    const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
    if (!match) {
      throw new _ErrorCtor("Invalid widget URL: " + url);
    }
    const protocol = match[1].toLowerCase() + ":";
    if (protocol !== "https:" && protocol !== "http:") {
      throw new _ErrorCtor("Widget URLs must use http: or https:, received: " + protocol);
    }
    if (!/^https?:\\/\\/[^\\/\\s]+(?:\\/[^\\s]*)?$/i.test(url) || /[\\s\\r\\n\\0]/.test(url)) {
      throw new _ErrorCtor("Invalid widget URL: " + url);
    }
    return url;
  }

  const ui = _ObjectFreeze({
    stack: (children, opts) => ({
      type: "stack",
      direction: opts?.direction ?? "vertical",
      ...(opts?.gap === undefined ? {} : { gap: opts.gap }),
      children: _ArrayFrom(children),
    }),
    row: (children, gap) => ({
      type: "stack",
      direction: "horizontal",
      ...(gap === undefined ? {} : { gap }),
      children: _ArrayFrom(children),
    }),
    stat: (value, label, opts) => ({
      type: "stat",
      value,
      label,
      ...(opts?.delta === undefined ? {} : { delta: opts.delta }),
      ...(opts?.tone === undefined ? {} : { tone: opts.tone }),
    }),
    kv: (items) => ({ type: "kv", items }),
    list: (items) => ({ type: "list", items }),
    table: (columns, rows) => ({
      type: "table",
      columns: _ArrayFrom(columns),
      rows: _ArrayFrom(rows, (row) => _ArrayFrom(row)),
    }),
    timeline: (items) => ({ type: "timeline", items }),
    chart: (variant, values, opts) => ({
      type: "chart",
      variant,
      values: _ArrayFrom(values),
      ...(opts?.labels === undefined ? {} : { labels: _ArrayFrom(opts.labels) }),
      ...(opts?.unit === undefined ? {} : { unit: opts.unit }),
    }),
    badge: (label, tone = "neutral") => ({ type: "badge", label, tone }),
    progress: (label, value, detail) => ({
      type: "progress",
      label,
      value: _MathMax(0, _MathMin(100, value)),
      ...(detail === undefined ? {} : { detail }),
    }),
    alert: (tone, title, description) => ({
      type: "alert",
      tone,
      title,
      ...(description === undefined ? {} : { description }),
    }),
    empty: (message) => ({ type: "empty", message }),
    button: (label, onPress, variant) => ({
      type: "button",
      label,
      onPress,
      ...(variant === undefined ? {} : { variant }),
    }),
    audio: (input) => {
      if (!input || typeof input !== "object") {
        throw new _ErrorCtor("ui.audio(input) requires an object with title and streamUrl.");
      }
      const streamUrl = assertSafeHttpUrl(input.streamUrl);
      const stations = Array.isArray(input.stations)
        ? _ArrayFrom(input.stations, (s) => ({
            label: _String(s?.label ?? "").trim(),
            streamUrl: assertSafeHttpUrl(s?.streamUrl),
          }))
        : undefined;
      return {
        type: "audio",
        title: _String(input.title ?? "").trim(),
        streamUrl,
        ...(input.subtitle === undefined ? {} : { subtitle: _String(input.subtitle) }),
        ...(stations === undefined ? {} : { stations }),
      };
    },
  });

  const nav = _ObjectFreeze({
    openThread: (threadRefOrEnvId, maybeThreadId) => {
      if (typeof threadRefOrEnvId === "string") {
        if (!maybeThreadId) {
          throw new _ErrorCtor("nav.openThread(environmentId, threadId) requires threadId");
        }
        return {
          kind: "open_thread",
          threadRef: { environmentId: threadRefOrEnvId, threadId: maybeThreadId },
        };
      }
      return { kind: "open_thread", threadRef: threadRefOrEnvId };
    },
    openAction: (actionId) => ({ kind: "open_action", actionId }),
    openGoal: (spaceId, goalId) => ({ kind: "open_goal", spaceId, goalId }),
    openUrl: (url) => ({ kind: "open_url", url: assertSafeHttpUrl(url) }),
    refresh: () => ({ kind: "refresh" }),
    askOrchestrator: (prompt) => {
      const trimmed = _String(prompt ?? "").trim();
      if (trimmed.length === 0) {
        throw new _ErrorCtor("askOrchestrator prompt must be non-empty");
      }
      return { kind: "ask_orchestrator", prompt: trimmed };
    },
  });

  function defineWidget(def) {
    return def;
  }

  globalThis.defineWidget = defineWidget;
  globalThis.ui = ui;
  globalThis.nav = nav;
  globalThis.console = _ObjectFreeze({ log() {}, warn() {}, error() {} });

  let widgetReadFn = null;
  let widgetRenderFn = null;
  let armedCommand = null;
  let lastError = "";
  let readState = "idle";
  let readError = "";
  let readData = "";
  let renderTree = "";

  function buildContext(meta) {
    const caps = meta.capabilities || {};
    const frozenConfig = _ObjectFreeze({ ...(meta.config || {}) });
    return _ObjectFreeze({
      now: meta.now,
      size: meta.size,
      config: frozenConfig,
      echo: caps.echoRead
        ? _ObjectFreeze({
            spaces: () => hostCall("echo.spaces", {}),
            goals: () => hostCall("echo.goals", {}),
            checks: () => hostCall("echo.checks", {}),
            actions: (filter) => hostCall("echo.actions", { status: filter?.status }),
            getState: () => hostCall("echo.getState", {}),
          })
        : undefined,
      t3: caps.t3Read
        ? _ObjectFreeze({
            threads: (filter) => hostCall("t3.threads", { status: filter?.status }),
            pullRequests: (filter) => hostCall("t3.pullRequests", { state: filter?.state }),
            issues: (filter) => hostCall("t3.issues", { state: filter?.state }),
            usage: () => hostCall("t3.usage", {}),
            environments: () => hostCall("t3.environments", {}),
            getState: () => hostCall("t3.getState", {}),
          })
        : undefined,
      http: (caps.http?.length ?? 0) > 0
        ? _ObjectFreeze({
            get: async (url, headers) => {
              const res = await hostCall("http.get", { url, headers });
              const text = _String(res?.text ?? "");
              return _ObjectFreeze({
                status: _Number(res?.status ?? 0),
                text,
                json: () => _JSONParse(text),
              });
            },
            getJson: (url, headers) => hostCall("http.getJson", { url, headers }),
            getText: (url, headers) => hostCall("http.getText", { url, headers }),
          })
        : undefined,
      mcp: (caps.mcp?.length ?? 0) > 0
        ? _ObjectFreeze({
            call: (server, tool, args) => hostCall("mcp.call", { server, tool, args }),
          })
        : undefined,
      exec: (caps.exec?.length ?? 0) > 0
        ? _ObjectFreeze({
            run: (command, args) => hostCall("exec.run", { command, args }),
          })
        : undefined,
    });
  }

  function finishRead(failed, errStr, dataJson) {
    if (readState !== "pending") return;
    readState = failed ? "failed" : "done";
    readError = typeof errStr === "string" && errStr.length > 0 ? errStr : "Widget read() failed.";
    readData = typeof dataJson === "string" ? dataJson : "null";
  }

  function loadWidget(factory) {
    if (widgetReadFn !== null || typeof factory !== "function") {
      lastError = "Widget module cannot be loaded.";
      return;
    }
    const widgetDef = factory();
    if (!widgetDef || typeof widgetDef.read !== "function" || typeof widgetDef.render !== "function") {
      lastError = "Widget must default-export defineWidget({ read, render }).";
      return;
    }
    widgetReadFn = widgetDef.read;
    widgetRenderFn = widgetDef.render;
  }

  function startRead(meta) {
    if (typeof widgetReadFn !== "function" || readState !== "idle") {
      lastError = "Widget read() cannot be started.";
      return;
    }
    readState = "pending";
    let readResult;
    try {
      readResult = widgetReadFn(buildContext(meta || {}));
    } catch (err) {
      finishRead(true, extractErrorMessage(err), "");
      return;
    }
    try {
      _PromiseThen.call(
        _PromiseResolve(readResult),
        (val) => {
          try {
            const json = _JSONStringify(val === undefined ? null : val);
            finishRead(false, "", json === undefined ? "null" : json);
          } catch (serErr) {
            finishRead(true, extractErrorMessage(serErr), "");
          }
        },
        (rejErr) => {
          finishRead(true, extractErrorMessage(rejErr), "");
        },
      );
    } catch (promErr) {
      finishRead(true, extractErrorMessage(promErr), "");
    }
  }

  function renderWidget(cmd) {
    if (typeof widgetRenderFn !== "function" || typeof cmd.dataJson !== "string") {
      lastError = "Widget render() cannot be started.";
      return;
    }
    const data = _JSONParse(cmd.dataJson);
    const renderOpts = _ObjectFreeze({
      size: cmd.size,
      config: _ObjectFreeze({ ...(cmd.config || {}) }),
    });
    const tree = widgetRenderFn(data, renderOpts);
    if (tree !== null && typeof tree === "object" && typeof tree.then === "function") {
      throw new _ErrorCtor("Widget render() must be synchronous and return a WidgetUiNode, not a Promise.");
    }
    const treeJson = _JSONStringify(tree === undefined ? null : tree);
    renderTree = typeof treeJson === "string" ? treeJson : "null";
  }

  // Bridge 1 of 3: the harness stores the next command. Only a string is accepted.
  function arm(commandJson) {
    armedCommand = typeof commandJson === "string" ? commandJson : null;
  }

  // Bridge 2 of 3: installed as the global __echoEnter. It does nothing unless the harness has
  // just armed a command, so widget code that calls it gains nothing. Every error is turned into
  // a string here, inside the realm and inside the time budget, and nothing is returned.
  function enter(factory) {
    const commandJson = armedCommand;
    armedCommand = null;
    if (typeof commandJson !== "string") return;
    lastError = "";
    try {
      const cmd = _JSONParse(commandJson);
      const op = cmd.op;
      if (op === "load") loadWidget(factory);
      else if (op === "read") startRead(cmd.meta);
      else if (op === "rpc") deliverRpc(cmd);
      else if (op === "render") renderWidget(cmd);
      else lastError = "Unknown sandbox command.";
    } catch (err) {
      const message = extractErrorMessage(err);
      lastError = typeof message === "string" && message.length > 0 ? message : "Widget execution error";
    }
  }

  // Bridge 3 of 3: returns the realm state as one JSON string built from strings alone. The
  // object has no prototype, so serializing it cannot run a widget-defined toJSON.
  function collect() {
    const state = _ObjectCreate(null);
    state.error = typeof lastError === "string" ? lastError : "Widget execution error";
    state.outbox = typeof outbox === "string" ? outbox : "";
    state.readState = readState;
    state.readError = readError;
    state.readData = readData;
    state.renderTree = renderTree;
    outbox = "";
    return _JSONStringify(state);
  }

  return _ObjectFreeze({ arm, enter, collect });
})()`;

/**
 * Child-process harness. It runs with `WIDGET_SANDBOX_NODE_FLAGS`, a minimal environment and an
 * empty working directory, and it refuses to run a widget unless the runtime lockdown is in force.
 * It strips TypeScript, bundles local `./` helpers from `msg.files`, and brokers capabilities over
 * NDJSON. Widget code runs in a separate `vm` realm that holds no host value (see
 * `IN_REALM_BOOTSTRAP_SOURCE`), and only ever runs inside a timed `runInContext` call: the realm
 * has its own microtask queue, so promise continuations are covered by the same time budget.
 */
const SANDBOX_HARNESS_SOURCE = `
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import { stripTypeScriptTypes, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import * as readline from "node:readline";
import * as vm from "node:vm";
import { Worker } from "node:worker_threads";

const MAX_HOST_CALLS_PER_RUN = ${MAX_HOST_CALLS_PER_RUN};
const MAX_QUEUED_HOST_CALL_CHARS = ${MAX_QUEUED_HOST_CALL_CHARS};
const LOCKDOWN_VERSION = ${SANDBOX_LOCKDOWN_VERSION};

function writeLine(payload) {
  const serialized = JSON.stringify(payload) + "\\n";
  return new Promise((resolve) => {
    process.stdout.write(serialized, () => resolve());
  });
}

function sendResult(payload) {
  return writeLine({ type: "result", ...payload });
}

function expectDenied(label, attempt) {
  let code = "";
  try {
    attempt();
  } catch (err) {
    code = err instanceof Error && typeof err.code === "string" ? err.code : "";
  }
  if (code !== "ERR_ACCESS_DENIED") {
    throw new Error(label + " access is not denied by the Node.js permission model");
  }
}

// Fails closed: every check must pass before a widget is accepted. A runtime that ignores the
// permission flags (an old Node.js, or a desktop shell that drops them) is refused here.
function lockDownRuntime() {
  const permission = process.permission;
  if (!permission || typeof permission.has !== "function") {
    throw new Error("the Node.js permission model is not active");
  }
  for (const scope of ["fs.read", "fs.write", "child", "worker", "addon", "wasi", "inspector", "net"]) {
    if (permission.has(scope) !== false) {
      throw new Error("permission scope " + scope + " is not denied");
    }
  }
  // has() also answers false for a scope the runtime does not know, so each one is tried.
  expectDenied("filesystem read", () => fs.readdirSync(process.cwd()));
  expectDenied("filesystem write", () => fs.mkdirSync(process.cwd()));
  expectDenied("subprocess", () => childProcess.spawnSync("echo-widget-sandbox-permission-probe"));
  expectDenied("worker", () => {
    const worker = new Worker("", { eval: true });
    void worker.terminate();
  });

  let generated = false;
  try {
    generated = typeof new Function("return 1") === "function";
  } catch {
    generated = false;
  }
  if (generated) {
    throw new Error("code generation from strings is not disabled");
  }

  // Network. The harness needs none: HTTP is brokered by the parent. Where the permission model
  // covers the network it is already denied. The JavaScript entry points are closed as well, so
  // runtimes without that scope do not leave them open.
  const denied = function () {
    const err = new Error("Network access is disabled in the widget sandbox.");
    err.code = "ERR_ACCESS_DENIED";
    throw err;
  };
  const lock = (target, name) => {
    Object.defineProperty(target, name, {
      value: denied,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  };
  const dnsTargets = [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype];
  lock(net.Socket.prototype, "connect");
  lock(net.Server.prototype, "listen");
  for (const name of ["bind", "connect", "send"]) lock(dgram.Socket.prototype, name);
  for (const target of dnsTargets) {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (name === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(target, name);
      if (descriptor && typeof descriptor.value === "function") lock(target, name);
    }
  }
  for (const name of ["fetch", "WebSocket", "EventSource"]) {
    Object.defineProperty(globalThis, name, {
      value: undefined,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
  // Process controls the permission model does not cover.
  for (const name of [
    "kill", "_kill", "_debugProcess", "_debugEnd", "chdir", "abort", "dlopen",
    "setuid", "setgid", "seteuid", "setegid", "setgroups", "initgroups",
  ]) {
    if (typeof process[name] === "function") lock(process, name);
  }
  syncBuiltinESMExports();
  if (net.Socket.prototype.connect !== denied || dns.lookup !== denied || process.kill !== denied) {
    throw new Error("network and process controls could not be closed");
  }

  return {
    version: LOCKDOWN_VERSION,
    permission: true,
    codeGeneration: false,
    network: process.allowedNodeEnvironmentFlags.has("--allow-net") ? "permission" : "patched",
  };
}

let lockdown;
try {
  lockdown = lockDownRuntime();
} catch (err) {
  await sendResult({
    ok: false,
    error:
      "Widget sandbox refused to start: " +
      (err instanceof Error ? err.message : "runtime lockdown failed") +
      ".",
    durationMs: 1,
  });
  process.exit(1);
}

const IN_REALM_BOOTSTRAP = ${JSON.stringify(IN_REALM_BOOTSTRAP_SOURCE)};

const ENTRY_CANDIDATES = [
  "index.ts",
  "index.tsx",
  "index.js",
  "widget.tsx",
  "widget.ts",
  "widget.js",
];

function resolveLocalModulePath(fromFile, specifier, files) {
  if (specifier === "@echo/widget-sdk") {
    return "@echo/widget-sdk";
  }
  if (specifier.includes("\\\\") || specifier.includes("\\0")) {
    throw new Error("Disallowed import path in widget: " + JSON.stringify(specifier));
  }
  const rawSegments = specifier.split("/");
  if (rawSegments.includes("..")) {
    throw new Error(
      "Custom widgets may only import from '@echo/widget-sdk' or local './...' helper files (path traversal '..' blocked: " +
        JSON.stringify(specifier) +
        ").",
    );
  }
  if (!specifier.startsWith("./")) {
    throw new Error(
      "Custom widgets may only import from '@echo/widget-sdk' or local './...' helper files (blocked: " +
        JSON.stringify(specifier) +
        ").",
    );
  }

  const fromDirParts = fromFile.includes("/") ? fromFile.split("/").slice(0, -1) : [];
  const relParts = specifier.slice(2).split("/").filter((seg) => seg.length > 0 && seg !== ".");
  const basePath = [...fromDirParts, ...relParts].join("/");

  const candidates = [
    basePath,
    basePath + ".ts",
    basePath + ".tsx",
    basePath + ".js",
    basePath + "/index.ts",
    basePath + "/index.js",
  ];
  for (const candidate of candidates) {
    if (Object.prototype.hasOwnProperty.call(files, candidate)) {
      return candidate;
    }
  }
  throw new Error(
    "Local widget helper module not found: " + JSON.stringify(specifier) + " (from " + fromFile + ")",
  );
}

function mapImportBindings(specList) {
  const out = [];
  for (const part of specList.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = /^([A-Za-z_$][\\w$]*)(?:\\s+as\\s+([A-Za-z_$][\\w$]*))?$/.exec(trimmed);
    if (match) {
      out.push(match[2] ? match[1] + ": " + match[2] : match[1]);
    }
  }
  return out.join(", ");
}

function parseExportList(specList) {
  const out = [];
  for (const part of specList.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = /^([A-Za-z_$][\\w$]*)(?:\\s+as\\s+([A-Za-z_$][\\w$]*))?$/.exec(trimmed);
    if (match) {
      out.push({ local: match[1], exported: match[2] ?? match[1] });
    }
  }
  return out;
}

function transformSingleModule(fileName, rawSource, files) {
  const jsSource = stripTypeScriptTypes(rawSource, { mode: "strip" });
  const deps = new Set();
  const namedExports = new Set();
  let importSeq = 0;

  const track = (specifier) => {
    const resolved = resolveLocalModulePath(fileName, specifier, files);
    if (resolved !== "@echo/widget-sdk") {
      deps.add(resolved);
    }
    return resolved;
  };

  let code = jsSource;

  code = code.replace(
    /(^|;)[ \\t]*import\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, spec) => sep + "__echoImport(" + JSON.stringify(track(spec)) + ");\\n",
  );
  code = code.replace(
    /(^|;)[ \\t]*import\\s+\\*\\s+as\\s+([A-Za-z_$][\\w$]*)\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, ns, spec) => sep + "const " + ns + " = __echoImport(" + JSON.stringify(track(spec)) + ");\\n",
  );
  code = code.replace(
    /(^|;)[ \\t]*import\\s+([A-Za-z_$][\\w$]*)\\s*,\\s*\\*\\s+as\\s+([A-Za-z_$][\\w$]*)\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, def, ns, spec) =>
      sep + "const " + ns + " = __echoImport(" + JSON.stringify(track(spec)) + "); const " + def + " = " + ns + ".default;\\n",
  );
  code = code.replace(
    /(^|;)[ \\t]*import\\s+([A-Za-z_$][\\w$]*)\\s*,\\s*\\{([\\s\\S]*?)\\}\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, def, bindings, spec) => {
      const tmp = "__imp_" + (++importSeq);
      const mapped = mapImportBindings(bindings);
      const named = mapped ? " const { " + mapped + " } = " + tmp + ";" : "";
      return sep + "const " + tmp + " = __echoImport(" + JSON.stringify(track(spec)) + "); const " + def + " = " + tmp + ".default;" + named + "\\n";
    },
  );
  code = code.replace(
    /(^|;)[ \\t]*import\\s+\\{([\\s\\S]*?)\\}\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, bindings, spec) => {
      const resolved = JSON.stringify(track(spec));
      const mapped = mapImportBindings(bindings);
      return mapped
        ? sep + "const { " + mapped + " } = __echoImport(" + resolved + ");\\n"
        : sep + "__echoImport(" + resolved + ");\\n";
    },
  );
  code = code.replace(
    /(^|;)[ \\t]*import\\s+([A-Za-z_$][\\w$]*)\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, def, spec) => sep + "const " + def + " = __echoImport(" + JSON.stringify(track(spec)) + ").default;\\n",
  );

  if (/(?:^|;)[ \\t]*import\\s+(?!\\()/m.test(code)) {
    throw new Error("Custom widgets may only import from '@echo/widget-sdk' or local './...' helper files.");
  }

  code = code.replace(/(^|;)[ \\t]*export\\s+default\\s+/gm, "$1__exports.default = ");
  code = code.replace(
    /(^|;)[ \\t]*export\\s+\\*\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, spec) => sep + "Object.assign(__exports, __echoImport(" + JSON.stringify(track(spec)) + "));\\n",
  );
  code = code.replace(
    /(^|;)[ \\t]*export\\s+\\*\\s+as\\s+([A-Za-z_$][\\w$]*)\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, ns, spec) => sep + "__exports." + ns + " = __echoImport(" + JSON.stringify(track(spec)) + ");\\n",
  );
  code = code.replace(
    /(^|;)[ \\t]*export\\s+\\{([\\s\\S]*?)\\}\\s+from\\s+["']([^"']+)["'][ \\t]*(?:;|(?=\\r?\\n|$))/gm,
    (_m, sep, specs, spec) => {
      const tmp = "__re_" + (++importSeq);
      const entries = parseExportList(specs);
      const assigns = entries.map((e) => "__exports." + e.exported + " = " + tmp + "." + e.local + ";").join(" ");
      return sep + "const " + tmp + " = __echoImport(" + JSON.stringify(track(spec)) + "); " + assigns + "\\n";
    },
  );
  code = code.replace(/(^|;)[ \\t]*export\\s+\\{([\\s\\S]*?)\\}[ \\t]*(?:;|(?=\\r?\\n|$))/gm, (_m, sep, specs) => {
    const entries = parseExportList(specs);
    return sep + entries.map((e) => "__exports." + e.exported + " = " + e.local + ";").join(" ") + "\\n";
  });
  code = code.replace(
    /(^|;)[ \\t]*export\\s+(async\\s+)?function\\s+([A-Za-z_$][\\w$]*)\\b/gm,
    (_m, sep, asyncKw, name) => {
      namedExports.add(name);
      return sep + (asyncKw ?? "") + "function " + name;
    },
  );
  code = code.replace(/(^|;)[ \\t]*export\\s+class\\s+([A-Za-z_$][\\w$]*)\\b/gm, (_m, sep, name) => {
    namedExports.add(name);
    return sep + "class " + name;
  });
  code = code.replace(
    /(^|;)[ \\t]*export\\s+(const|let|var)\\s+\\{([^}]+)\\}/gm,
    (_m, sep, kind, bindings) => {
      for (const part of bindings.split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const colonIdx = trimmed.indexOf(":");
        const target = (colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : trimmed).split("=")[0]?.trim();
        if (target && /^[A-Za-z_$][\\w$]*$/.test(target)) {
          namedExports.add(target);
        }
      }
      return sep + kind + " {" + bindings + "}";
    },
  );
  code = code.replace(
    /(^|;)[ \\t]*export\\s+(const|let|var)\\s+([A-Za-z_$][\\w$]*)\\b/gm,
    (_m, sep, kind, name) => {
      namedExports.add(name);
      return sep + kind + " " + name;
    },
  );

  if (namedExports.size > 0) {
    const tail = [...namedExports].map((name) => "__exports." + name + " = " + name + ";").join("\\n");
    code = code + "\\n" + tail;
  }

  return { code, dependencies: [...deps] };
}

function bundleWidgetFiles(files) {
  const safeFiles = Object.create(null);
  for (const [k, v] of Object.entries(files ?? {})) {
    if (
      typeof k === "string" &&
      typeof v === "string" &&
      !k.startsWith("/") &&
      !k.includes("..") &&
      !k.includes("\\\\") &&
      !k.includes("\\0")
    ) {
      safeFiles[k] = v;
    }
  }
  const entryFile = ENTRY_CANDIDATES.find((candidate) =>
    Object.prototype.hasOwnProperty.call(safeFiles, candidate),
  );
  if (!entryFile) {
    throw new Error("Widget bundle is missing index.ts / widget.tsx entry file.");
  }

  const compiled = new Map();
  const queue = [entryFile];
  while (queue.length > 0) {
    const current = queue.shift();
    if (compiled.has(current)) continue;
    const raw = safeFiles[current];
    if (raw === undefined) {
      throw new Error("Missing widget source file: " + current);
    }
    const result = transformSingleModule(current, raw, safeFiles);
    compiled.set(current, result.code);
    for (const dep of result.dependencies) {
      if (!compiled.has(dep)) queue.push(dep);
    }
  }

  const factoryEntries = [...compiled.entries()]
    .map(([fileName, body]) => JSON.stringify(fileName) + ": function(__echoImport, __exports) {\\n" + body + "\\n}")
    .join(",\\n");

  return (
    "(function() {\\n" +
    "  const __sdk = Object.freeze({ defineWidget, ui, nav });\\n" +
    "  const __factories = {\\n" + factoryEntries + "\\n  };\\n" +
    "  const __cache = Object.create(null);\\n" +
    "  function __echoImport(spec) {\\n" +
    "    if (spec === \\"@echo/widget-sdk\\") return __sdk;\\n" +
    "    if (Object.prototype.hasOwnProperty.call(__cache, spec)) return __cache[spec];\\n" +
    "    if (!Object.prototype.hasOwnProperty.call(__factories, spec)) {\\n" +
    "      throw new Error(\\"Local widget module not found: \\" + spec);\\n" +
    "    }\\n" +
    "    const exportsObj = Object.create(null);\\n" +
    "    __cache[spec] = exportsObj;\\n" +
    "    __factories[spec](__echoImport, exportsObj);\\n" +
    "    return exportsObj;\\n" +
    "  }\\n" +
    "  return __echoImport(" + JSON.stringify(entryFile) + ").default;\\n" +
    "})"
  );
}

const ENTER_SCRIPT = new vm.Script("__echoEnter()", { filename: "__echo_enter.js" });

function budgetError(phase, limits) {
  if (phase === "render") return "Widget render() exceeded the " + limits.renderMs + "ms budget.";
  if (phase === "load") {
    return "Widget module evaluation exceeded the " + limits.readCpuMs + "ms CPU budget.";
  }
  return "Widget read() exceeded the " + limits.readCpuMs + "ms CPU budget.";
}

function positiveLimit(value, fallback) {
  return Number.isFinite(value) && value > 0 ? Number(value) : fallback;
}

// Creates the widget realm and returns the only way into it. Each entry arms one command, runs
// it (and every microtask it queues) under a time budget, then reads the realm state back as a
// string. Values thrown out of the realm are never inspected.
function createRealm(limits) {
  const sandboxGlobals = Object.create(null);
  const context = vm.createContext(sandboxGlobals, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });
  let arm;
  let collect;
  let enterFn;
  try {
    const controller = vm.runInContext(IN_REALM_BOOTSTRAP, context, {
      filename: "__echo_bootstrap.js",
      timeout: limits.readCpuMs,
    });
    arm = controller.arm;
    collect = controller.collect;
    enterFn = controller.enter;
  } catch {
    throw new Error("Widget sandbox bootstrap failed.");
  }
  if (typeof arm !== "function" || typeof collect !== "function" || typeof enterFn !== "function") {
    throw new Error("Widget sandbox bootstrap failed.");
  }
  // Permanent and read-only, so widget code cannot replace or shadow the entry point.
  Object.defineProperty(sandboxGlobals, "__echoEnter", {
    value: enterFn,
    writable: false,
    configurable: false,
    enumerable: false,
  });

  const text = (value) => (typeof value === "string" ? value : "");
  return function enterRealm(command, phase, script) {
    const timeoutMs = phase === "render" ? limits.renderMs : limits.readCpuMs;
    const started = performance.now();
    let raw;
    try {
      arm(JSON.stringify(command));
      (script ?? ENTER_SCRIPT).runInContext(context, { timeout: timeoutMs });
      raw = collect();
    } catch {
      throw new Error(
        performance.now() - started >= timeoutMs - 1
          ? budgetError(phase, limits)
          : "Widget execution failed inside the sandbox.",
      );
    }
    let state = null;
    try {
      state = typeof raw === "string" ? JSON.parse(raw) : null;
    } catch {
      state = null;
    }
    if (state === null || typeof state !== "object") {
      throw new Error("Widget sandbox returned an invalid state.");
    }
    return {
      error: text(state.error),
      outbox: text(state.outbox),
      readState: text(state.readState),
      readError: text(state.readError),
      readData: text(state.readData),
      renderTree: text(state.renderTree),
    };
  };
}

function parseQueuedHostCalls(outbox) {
  if (outbox === "") return [];
  if (outbox.length > MAX_QUEUED_HOST_CALL_CHARS) {
    throw new Error("Widget queued too much host call data.");
  }
  let list;
  try {
    list = JSON.parse("[" + outbox + "]");
  } catch {
    throw new Error("Widget produced an invalid host call queue.");
  }
  const calls = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      !Number.isSafeInteger(entry.id) ||
      entry.id < 1 ||
      typeof entry.method !== "string" ||
      entry.method.length > 64
    ) {
      throw new Error("Widget produced an invalid host call queue.");
    }
    const params =
      entry.params && typeof entry.params === "object" && !Array.isArray(entry.params)
        ? entry.params
        : {};
    calls.push({ id: entry.id, method: entry.method, params });
  }
  return calls;
}

const rpcResponses = [];
let rpcWaiter = null;

function nextRpcResponse() {
  if (rpcResponses.length > 0) return Promise.resolve(rpcResponses.shift());
  return new Promise((resolve) => {
    rpcWaiter = resolve;
  });
}

async function runPayload(msg) {
  const startMs = Date.now();
  try {
    const limits = {
      readCpuMs: positiveLimit(msg.limits?.readCpuMs, 2000),
      renderMs: positiveLimit(msg.limits?.renderMs, 200),
      dataBytes: positiveLimit(msg.limits?.dataBytes, 262144),
    };
    const slug = typeof msg.slug === "string" ? msg.slug : "widget";
    const enterRealm = createRealm(limits);

    const loadScript = new vm.Script("__echoEnter(" + bundleWidgetFiles(msg.files) + ")", {
      filename: slug + "/widget.js",
    });
    let state = enterRealm({ op: "load" }, "load", loadScript);
    if (state.error) throw new Error(state.error);

    state = enterRealm(
      {
        op: "read",
        meta: {
          now: new Date().toISOString(),
          size: msg.size,
          config: msg.config ?? {},
          capabilities: msg.capabilities ?? {},
        },
      },
      "read",
    );

    const outstanding = new Set();
    let totalCalls = 0;
    for (;;) {
      if (state.error) throw new Error(state.error);
      if (state.readState === "failed") throw new Error(state.readError || "Widget read() failed.");
      if (state.readState === "done") break;
      for (const call of parseQueuedHostCalls(state.outbox)) {
        totalCalls += 1;
        if (totalCalls > MAX_HOST_CALLS_PER_RUN || outstanding.has(call.id)) {
          throw new Error(
            "Widget exceeded the limit of " + MAX_HOST_CALLS_PER_RUN + " host calls per refresh.",
          );
        }
        outstanding.add(call.id);
        process.stdout.write(JSON.stringify({ type: "rpc", ...call }) + "\\n");
      }
      if (outstanding.size === 0) {
        // The realm has no timers. With no host call in flight nothing can resume read().
        throw new Error("Widget read() never settled: it awaits a promise that no host call can resolve.");
      }
      let response;
      do {
        response = await nextRpcResponse();
      } while (!outstanding.delete(response.id));
      state = enterRealm(
        { op: "rpc", id: response.id, ok: response.ok, value: response.value, error: response.error },
        "read",
      );
    }

    const dataJson = state.readData || "null";
    if (Buffer.byteLength(dataJson, "utf8") > limits.dataBytes) {
      throw new Error("Widget read() data exceeded the 256 KB limit.");
    }
    const data = JSON.parse(dataJson);

    state = enterRealm(
      { op: "render", dataJson, size: msg.size, config: msg.config ?? {} },
      "render",
    );
    if (state.error) throw new Error(state.error);
    const tree = JSON.parse(state.renderTree || "null");

    await sendResult({
      ok: true,
      data,
      tree,
      durationMs: Math.max(1, Date.now() - startMs),
    });
  } catch (err) {
    await sendResult({
      ok: false,
      error: err instanceof Error ? err.message : "Widget execution failed.",
      durationMs: Math.max(1, Date.now() - startMs),
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let started = false;

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg === null || typeof msg !== "object") return;
  if (msg.type === "run") {
    if (started) return;
    started = true;
    void runPayload(msg).finally(() => process.exit(0));
  } else if (msg.type === "rpc_response") {
    const response = {
      id: Number(msg.id),
      ok: msg.ok === true,
      value: msg.value,
      error: typeof msg.error === "string" ? msg.error : "",
    };
    if (rpcWaiter) {
      const resolve = rpcWaiter;
      rpcWaiter = null;
      resolve(response);
    } else {
      rpcResponses.push(response);
    }
  }
});
// The parent is gone: there is nobody left to report to.
rl.on("close", () => process.exit(0));

await writeLine({ type: "ready", lockdown });
`;

function isExpectedLockdown(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const report = value as Record<string, unknown>;
  return (
    report.version === SANDBOX_LOCKDOWN_VERSION &&
    report.permission === true &&
    report.codeGeneration === false &&
    (report.network === "permission" || report.network === "patched")
  );
}

/** The scratch directory holds the code the child runs, so nobody else may write to it. */
function assertPrivateDirectory(dir: string): void {
  const stat = NodeFS.lstatSync(dir);
  if (!stat.isDirectory()) {
    throw new Error("Widget sandbox scratch path is not a directory.");
  }
  if (typeof NodeProcess.getuid !== "function") return;
  if (stat.uid !== NodeProcess.getuid()) {
    throw new Error("Widget sandbox scratch directory is owned by another user.");
  }
  if ((stat.mode & 0o022) !== 0) {
    NodeFS.chmodSync(dir, 0o700);
    if ((NodeFS.lstatSync(dir).mode & 0o022) !== 0) {
      throw new Error("Widget sandbox scratch directory is writable by other users.");
    }
  }
}

function harnessFileIsIntact(path: string): boolean {
  const stat = NodeFS.lstatSync(path, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) return false;
  try {
    return NodeFS.readFileSync(path, "utf8") === SANDBOX_HARNESS_SOURCE;
  } catch {
    return false;
  }
}

function toWidgetUrlError(err: unknown): WidgetHostCallError {
  if (isWidgetUrlPolicyError(err)) {
    // The widget chose the origin, so repeating it tells it nothing. What the name resolved to
    // would map the host's network, so that is withheld.
    if (err.reason === "undeclared") return new WidgetHostCallError({ message: err.message });
    if (err.reason === "invalid") return new WidgetHostCallError({ message: "Invalid HTTP URL." });
    if (err.reason === "dns") {
      return new WidgetHostCallError({ message: "DNS lookup failed for the requested host." });
    }
    return new WidgetHostCallError({ message: "HTTP request blocked by SSRF protection." });
  }
  return new WidgetHostCallError({ message: "HTTP request was rejected." });
}

function requireCapability(approved: boolean | undefined, name: string): void {
  if (!approved)
    throw new WidgetHostCallError({ message: `Capability '${name}' is not approved.` });
}

/**
 * Default process-isolated + VM-hardened `WidgetSandbox` implementation.
 *
 * Each run gets a fresh child runtime started with `WIDGET_SANDBOX_NODE_FLAGS`, a minimal scrubbed
 * environment and an empty working directory. The parent sends widget code only after the child
 * has reported that its lockdown is in force, and it treats everything the child sends back as
 * untrusted: host calls are checked against the approved capabilities, counted and rate limited,
 * and the returned data and UI tree are size-checked and schema-validated. Host failures reach
 * the widget as fixed messages, never as host error objects or their text.
 */
export class SubprocessWidgetSandbox implements WidgetSandbox {
  private readonly scratchDir: string;
  private readonly execPath: string;
  private readonly harnessName: string;
  private readonly httpFetcher: NonNullable<SubprocessWidgetSandboxOptions["httpFetcher"]>;
  private readonly onHostError: SubprocessWidgetSandboxOptions["onHostError"];

  constructor(options?: string | SubprocessWidgetSandboxOptions) {
    const opts: SubprocessWidgetSandboxOptions =
      typeof options === "string" ? { scratchDir: options } : (options ?? {});
    // The system temp directory is shared on some systems, so the default is per user.
    const userSuffix = typeof NodeProcess.getuid === "function" ? `-${NodeProcess.getuid()}` : "";
    this.scratchDir =
      opts.scratchDir ?? NodePath.join(NodeOS.tmpdir(), `echo-widget-sandbox${userSuffix}`);
    this.execPath = opts.execPath ?? NodeProcess.execPath;
    const hash = NodeCrypto.createHash("sha256")
      .update(SANDBOX_HARNESS_SOURCE)
      .digest("hex")
      .slice(0, 12);
    this.harnessName = `harness-${hash}.mjs`;
    this.ensureHarnessFile();
    this.httpFetcher =
      opts.httpFetcher ??
      ((url, headers, signal, target) => fetchPinnedHttp(url, headers, signal, target.addresses));
    this.onHostError = opts.onHostError;
  }

  /** Writes the harness if it is missing or differs from the expected source in any way. */
  private ensureHarnessFile(): string {
    NodeFS.mkdirSync(this.scratchDir, { recursive: true, mode: 0o700 });
    // Node grants the restricted child its entry file, but cannot follow a symlink
    // ancestor such as macOS /var. Resolve ancestors in the parent and keep the
    // scratch directory itself subject to the ownership and no-link checks.
    const { dir, base } = NodePath.parse(NodePath.resolve(this.scratchDir));
    const scratchDir = NodePath.join(NodeFS.realpathSync.native(dir), base);
    assertPrivateDirectory(scratchDir);
    const harnessPath = NodePath.join(scratchDir, this.harnessName);
    if (harnessFileIsIntact(harnessPath)) return harnessPath;

    const tmpPath = `${harnessPath}.${NodeProcess.pid}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      NodeFS.writeFileSync(tmpPath, SANDBOX_HARNESS_SOURCE, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      NodeFS.renameSync(tmpPath, harnessPath);
    } catch {
      try {
        NodeFS.rmSync(tmpPath, { force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
    // A concurrent run may have written it first. Either way it must now match exactly.
    if (!harnessFileIsIntact(harnessPath)) {
      throw new Error("Widget sandbox harness could not be written or verified.");
    }
    return harnessPath;
  }

  private reportHostError(slug: string, method: string, error: unknown): void {
    try {
      this.onHostError?.({ slug, method, error });
    } catch {
      // A failing diagnostics hook must not affect the widget run.
    }
  }

  async run(request: WidgetExecutionRequest): Promise<WidgetExecutionResult> {
    const stopSignal = request.signal;
    stopSignal?.throwIfAborted();
    const startMs = epochMillis();
    const harnessPath = this.ensureHarnessFile();
    const emptyCwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-w-run-"));
    // Cancels host work (HTTP, exec) that is still running when the widget run ends.
    const runAbort = new AbortController();

    try {
      return await new Promise<WidgetExecutionResult>((resolve, reject) => {
        const child = NodeChildProcess.spawn(
          this.execPath,
          [...WIDGET_SANDBOX_NODE_FLAGS, harnessPath],
          {
            cwd: emptyCwd,
            env: buildMinimalChildEnv(),
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        );

        let settled = false;
        let ready = false;
        let stderrText = "";
        let stdoutBuf = "";
        let diagnosticStdout = "";
        let hostCallsSeen = 0;
        let hostCallsActive = 0;
        const hostCallIds = new Set<number>();
        const hostCallQueue: Array<() => void> = [];

        const appendDiagnosticStdout = (text: string) => {
          if (diagnosticStdout.length >= MAX_CHILD_STDERR_BYTES) return;
          const prefix = diagnosticStdout.length > 0 ? "\n" : "";
          diagnosticStdout += `${prefix}${text}`.slice(
            0,
            MAX_CHILD_STDERR_BYTES - diagnosticStdout.length,
          );
        };

        const safeWriteStdin = (payload: string) => {
          if (settled || child.stdin.destroyed || !child.stdin.writable) return;
          try {
            child.stdin.write(payload);
          } catch {
            // Child closed stdin early; close/error handlers will report the failure cleanly.
          }
        };

        // Guard pipe streams against EPIPE/ERR_STREAM_DESTROYED crashes when a child exits mid-write.
        child.stdin.on("error", () => {});
        child.stdout.on("error", () => {});
        child.stderr.on("error", () => {});

        const killChild = () => {
          runAbort.abort();
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill("SIGKILL");
            } catch {
              // already exited
            }
          }
        };

        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(wallTimer);
          stopSignal?.removeEventListener("abort", onAbort);
          // A late host reply must not start queued calls after the child has exited.
          hostCallQueue.length = 0;
          killChild();
          fn();
        };
        const fail = (message: string) => finish(() => reject(new Error(message)));
        const onAbort = () => finish(() => reject(stopSignal?.reason));
        const wallTimer = setTimeout(() => {
          fail(
            `Widget "${request.slug}" exceeded wall-clock limit (${WIDGET_LIMITS.readWallMs}ms).`,
          );
        }, WIDGET_LIMITS.readWallMs);

        const startHostCall = (id: number, method: string, params: Record<string, unknown>) => {
          const begin = () => {
            hostCallsActive += 1;
            void this.answerHostCall(request, method, params, runAbort.signal).then((answer) => {
              hostCallsActive -= 1;
              safeWriteStdin(`{"type":"rpc_response","id":${id},${answer}}\n`);
              hostCallQueue.shift()?.();
            });
          };
          if (hostCallsActive < MAX_CONCURRENT_HOST_CALLS) begin();
          else hostCallQueue.push(begin);
        };

        const handleResult = (msg: Record<string, unknown>) => {
          if (msg.ok !== true) {
            fail(
              typeof msg.error === "string" && msg.error.length > 0
                ? msg.error.slice(0, MAX_WIDGET_ERROR_CHARS)
                : "Widget execution failed",
            );
            return;
          }
          if (!ready) {
            fail(
              `Widget "${request.slug}" produced a result before the sandbox confirmed its lockdown.`,
            );
            return;
          }
          const data = msg.data ?? null;
          const dataBytes = Buffer.byteLength(JSON.stringify(data), "utf8");
          if (dataBytes > WIDGET_LIMITS.dataBytes) {
            fail("Widget read() data exceeded the 256 KB limit.");
            return;
          }
          const rawTreeJson = JSON.stringify(msg.tree ?? null);
          const treeBytes = Buffer.byteLength(rawTreeJson, "utf8");
          if (treeBytes > WIDGET_LIMITS.treeBytes) {
            fail(
              `Widget UI tree (${treeBytes} bytes) exceeded the ${WIDGET_LIMITS.treeBytes}-byte limit.`,
            );
            return;
          }
          let validatedTree: WidgetUiNode;
          try {
            validatedTree = decodeWidgetUiNode(msg.tree);
          } catch (validationErr) {
            fail(
              `Widget "${request.slug}" returned an invalid WidgetUiNode tree: ${
                validationErr instanceof Error ? validationErr.message : String(validationErr)
              }`,
            );
            return;
          }
          const nodeCount = countWidgetTreeNodes(validatedTree);
          if (nodeCount > WIDGET_LIMITS.treeNodes) {
            fail(
              `Widget UI tree (${nodeCount} nodes) exceeded the ${WIDGET_LIMITS.treeNodes}-node limit.`,
            );
            return;
          }
          // The child's own timing is used only when it is plausible.
          const elapsedMs = Math.max(1, epochMillis() - startMs);
          const reportedMs = typeof msg.durationMs === "number" ? msg.durationMs : Number.NaN;
          const durationMs =
            Number.isFinite(reportedMs) && reportedMs >= 1 && reportedMs <= elapsedMs
              ? Math.round(reportedMs)
              : elapsedMs;
          finish(() => resolve({ data, tree: validatedTree, durationMs }));
        };

        const handleMessage = (msg: Record<string, unknown>) => {
          if (msg.type === "ready") {
            if (ready || !isExpectedLockdown(msg.lockdown)) {
              fail(
                `Widget sandbox for "${request.slug}" did not confirm the required runtime lockdown.`,
              );
              return;
            }
            ready = true;
            safeWriteStdin(
              `${JSON.stringify({
                type: "run",
                slug: request.slug,
                files: request.files,
                size: request.size,
                config: request.config,
                capabilities: request.approvedCapabilities,
                limits: WIDGET_LIMITS,
              })}\n`,
            );
          } else if (msg.type === "rpc") {
            const id = msg.id;
            hostCallsSeen += 1;
            if (
              !ready ||
              typeof id !== "number" ||
              !Number.isSafeInteger(id) ||
              id < 1 ||
              hostCallIds.has(id) ||
              hostCallsSeen > MAX_HOST_CALLS_PER_RUN
            ) {
              fail(
                `Widget "${request.slug}" exceeded the limit of ${MAX_HOST_CALLS_PER_RUN} host calls per refresh.`,
              );
              return;
            }
            hostCallIds.add(id);
            const params =
              msg.params !== null && typeof msg.params === "object" && !Array.isArray(msg.params)
                ? (msg.params as Record<string, unknown>)
                : {};
            startHostCall(id, typeof msg.method === "string" ? msg.method : "", params);
          } else if (msg.type === "result") {
            handleResult(msg);
          }
        };

        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
          if (stderrText.length < MAX_CHILD_STDERR_BYTES) {
            stderrText += chunk.slice(0, MAX_CHILD_STDERR_BYTES - stderrText.length);
          }
        });

        child.on("error", (err) => {
          finish(() => reject(err));
        });

        child.on("close", (code, signal) => {
          if (!settled) {
            const trailingStdout = stdoutBuf.trim();
            if (trailingStdout) {
              appendDiagnosticStdout(trailingStdout);
            }
            const detailParts: Array<string> = [];
            if (stderrText.trim()) detailParts.push(stderrText.trim());
            if (diagnosticStdout.trim()) detailParts.push(`stdout: ${diagnosticStdout.trim()}`);
            const exitDescriptor = signal
              ? `code=${code ?? "null"}, signal=${signal}`
              : `code=${code ?? "null"}`;
            fail(
              `Widget sandbox process exited unexpectedly (${exitDescriptor}): ${detailParts.join(" | ") || "no output"}`,
            );
          }
        });

        // A multibyte character can straddle pipe chunks in either data or an RPC payload.
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          if (settled) return;
          stdoutBuf += chunk;
          if (Buffer.byteLength(stdoutBuf, "utf8") > MAX_CHILD_STDOUT_BUFFER_BYTES) {
            fail(
              `Widget "${request.slug}" exceeded sandbox IPC buffer limit (${MAX_CHILD_STDOUT_BUFFER_BYTES} bytes).`,
            );
            return;
          }
          let newlineIndex = stdoutBuf.indexOf("\n");
          while (newlineIndex !== -1 && !settled) {
            const line = stdoutBuf.slice(0, newlineIndex).trim();
            stdoutBuf = stdoutBuf.slice(newlineIndex + 1);
            newlineIndex = stdoutBuf.indexOf("\n");
            if (!line) continue;

            let msg: unknown;
            try {
              msg = JSON.parse(line);
            } catch {
              appendDiagnosticStdout(line);
              continue;
            }
            if (msg === null || typeof msg !== "object" || Array.isArray(msg)) {
              appendDiagnosticStdout(line);
              continue;
            }
            handleMessage(msg as Record<string, unknown>);
          }
        });
        if (stopSignal?.aborted) onAbort();
        else stopSignal?.addEventListener("abort", onAbort, { once: true });
      });
    } finally {
      runAbort.abort();
      try {
        NodeFS.rmSync(emptyCwd, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
      } catch {
        // On Windows, a just-killed child process may briefly hold its cwd handle; clean up asynchronously.
        setTimeout(() => {
          try {
            NodeFS.rmSync(emptyCwd, {
              recursive: true,
              force: true,
              maxRetries: 3,
              retryDelay: 50,
            });
          } catch {
            // ignore temp cleanup failure
          }
        }, 150).unref?.();
      }
    }
  }

  /**
   * Runs one host call and returns the body of its response line. It never rejects and never
   * passes a host error to the widget: only a `WidgetHostCallError` message crosses over, and
   * the value is plain JSON, so no host object or promise can.
   */
  private async answerHostCall(
    request: WidgetExecutionRequest,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<string> {
    try {
      const value = await this.handleHostRpc(request, method, params, signal);
      const valueJson = JSON.stringify(value);
      if (valueJson === undefined) return `"ok":true`;
      if (Buffer.byteLength(valueJson, "utf8") > MAX_HOST_CALL_RESPONSE_BYTES) {
        throw new WidgetHostCallError({
          message: "Host response exceeded the widget bridge size limit.",
        });
      }
      return `"ok":true,"value":${valueJson}`;
    } catch (err) {
      if (signal.aborted) return `"ok":false`;
      if (isWidgetHostCallError(err)) {
        return `"ok":false,"error":${JSON.stringify(err.message.slice(0, MAX_WIDGET_ERROR_CHARS))}`;
      }
      this.reportHostError(request.slug, method, err);
      const label = /^[A-Za-z0-9.]{1,40}$/u.test(method) ? method : "unknown";
      return `"ok":false,"error":${JSON.stringify(`Host call "${label}" failed.`)}`;
    }
  }

  private async handleHostRpc(
    request: WidgetExecutionRequest,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const caps = request.approvedCapabilities;
    switch (method) {
      case "echo.getState": {
        requireCapability(caps.echoRead, "echoRead");
        return request.bridge.readEchoState();
      }

      case "echo.spaces": {
        requireCapability(caps.echoRead, "echoRead");
        const state = await request.bridge.readEchoState("spaces");
        return Array.isArray(state.spaces) ? state.spaces : [];
      }

      case "echo.goals": {
        requireCapability(caps.echoRead, "echoRead");
        const state = await request.bridge.readEchoState("goals");
        return Array.isArray(state.goals) ? state.goals : [];
      }

      case "echo.checks": {
        requireCapability(caps.echoRead, "echoRead");
        const state = await request.bridge.readEchoState("checks");
        return Array.isArray(state.checks) ? state.checks : [];
      }

      case "echo.actions": {
        requireCapability(caps.echoRead, "echoRead");
        const statusFilter =
          typeof params.status === "string" && params.status.length > 0 ? params.status : undefined;
        if (statusFilter !== undefined && !isActionStatus(statusFilter)) return [];
        const state = await request.bridge.readEchoState("actions", statusFilter);
        const actions = Array.isArray(state.actions) ? state.actions : [];
        if (!statusFilter) return actions;
        return actions.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly status?: unknown }).status === statusFilter,
        );
      }

      case "t3.getState": {
        requireCapability(caps.t3Read, "t3Read");
        return request.bridge.readT3State();
      }

      case "t3.threads": {
        requireCapability(caps.t3Read, "t3Read");
        const state = await request.bridge.readT3State();
        const threads = Array.isArray(state.threads) ? state.threads : [];
        const statusFilter =
          typeof params.status === "string" && params.status.length > 0 ? params.status : null;
        if (!statusFilter) return threads;
        return threads.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly status?: unknown }).status === statusFilter,
        );
      }

      case "t3.pullRequests": {
        requireCapability(caps.t3Read, "t3Read");
        const state = await request.bridge.readT3State();
        const prs = Array.isArray(state.pullRequests) ? state.pullRequests : [];
        const stateFilter =
          typeof params.state === "string" && params.state.length > 0 ? params.state : null;
        if (!stateFilter) return prs;
        return prs.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly state?: unknown }).state === stateFilter,
        );
      }

      case "t3.issues": {
        requireCapability(caps.t3Read, "t3Read");
        const state = await request.bridge.readT3State();
        const issues = Array.isArray(state.issues) ? state.issues : [];
        const stateFilter =
          typeof params.state === "string" && params.state.length > 0 ? params.state : null;
        if (!stateFilter) return issues;
        return issues.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly state?: unknown }).state === stateFilter,
        );
      }

      case "t3.usage": {
        requireCapability(caps.t3Read, "t3Read");
        const state = await request.bridge.readT3State();
        return Array.isArray(state.usage) ? state.usage : [];
      }

      case "t3.environments": {
        requireCapability(caps.t3Read, "t3Read");
        const t3State = await request.bridge.readT3State();
        if (Array.isArray(t3State.environments)) {
          return t3State.environments;
        }
        signal.throwIfAborted();
        const echoState = await request.bridge.readEchoState("environments");
        return Array.isArray(echoState.environments) ? echoState.environments : [];
      }

      case "http.get":
      case "http.getJson":
      case "http.getText": {
        let target: Awaited<ReturnType<typeof resolveAllowedHttpTarget>>;
        try {
          target = await resolveAllowedHttpTarget(
            typeof params.url === "string" ? params.url : "",
            caps.http ?? [],
          );
        } catch (err) {
          throw toWidgetUrlError(err);
        }
        signal.throwIfAborted();
        const headers = sanitizeWidgetRequestHeaders(params.headers);
        const timeout = AbortSignal.timeout(HTTP_TIMEOUT_MS);
        let res: WidgetHttpResponse;
        try {
          res = await this.httpFetcher(target.url, headers, AbortSignal.any([signal, timeout]), {
            addresses: target.addresses,
          });
        } catch (err) {
          if (signal.aborted || isWidgetHostCallError(err)) throw err;
          if (timeout.aborted) {
            throw new WidgetHostCallError({
              message: `HTTP request to ${target.url.origin} timed out.`,
            });
          }
          this.reportHostError(request.slug, method, err);
          throw new WidgetHostCallError({
            message: `HTTP request to ${target.url.origin} failed.`,
          });
        }
        const status = Number.isInteger(res.status) ? res.status : 0;
        if (
          typeof res.text !== "string" ||
          Buffer.byteLength(res.text, "utf8") > WIDGET_LIMITS.dataBytes
        ) {
          throw new WidgetHostCallError({ message: "HTTP response exceeded widget data limit." });
        }
        if (method === "http.get") {
          return { status, text: res.text };
        }
        if (!res.ok) {
          throw new WidgetHostCallError({ message: `HTTP ${status} from ${target.url.origin}` });
        }
        if (method === "http.getText") return res.text;
        try {
          return JSON.parse(res.text) as unknown;
        } catch {
          throw new WidgetHostCallError({ message: "HTTP response was not valid JSON." });
        }
      }

      case "mcp.call": {
        const allowed = caps.mcp ?? [];
        const server = String(params.server ?? "");
        const tool = String(params.tool ?? "");
        const args =
          params.args && typeof params.args === "object" && !Array.isArray(params.args)
            ? (params.args as Record<string, unknown>)
            : {};
        const matched = allowed.some((spec) => spec.server === server && spec.tool === tool);
        if (!matched) {
          throw new WidgetHostCallError({
            message: `MCP tool "${server}:${tool}" is not declared in approved capabilities.mcp.`,
          });
        }
        if (!request.bridge.callMcpTool) {
          throw new WidgetHostCallError({
            message: `MCP tool bridge is not configured on this host (cannot call "${server}:${tool}").`,
          });
        }
        return request.bridge.callMcpTool(server, tool, args);
      }

      case "exec.run": {
        const specs = caps.exec ?? [];
        const command = String(params.command ?? "");
        const args = Array.isArray(params.args) ? params.args.map(String) : [];
        const matched = specs.find(
          (spec) =>
            spec.command === command &&
            spec.args.length === args.length &&
            spec.args.every((a, i) => a === args[i]),
        );
        if (!matched) {
          throw new WidgetHostCallError({
            message: `Exec command "${command} ${args.join(" ")}" is not in the approved capabilities.exec allowlist.`,
          });
        }
        // Strictly non-shell execution (shell: false) with exact approved command & args and scrubbed env
        try {
          const { stdout, stderr } = await execFileAsync(matched.command, [...matched.args], {
            shell: false,
            timeout: matched.timeoutMs,
            maxBuffer: matched.maxOutputBytes,
            encoding: "utf8",
            env: buildScrubbedSafeEnv(),
            windowsHide: true,
            signal,
          });
          return { exitCode: 0, stdout, stderr };
        } catch (err) {
          signal.throwIfAborted();
          const execErr = err as {
            readonly code?: unknown;
            readonly killed?: boolean;
            readonly stdout?: unknown;
            readonly stderr?: unknown;
          };
          if (typeof execErr.code === "number" && !execErr.killed) {
            return {
              exitCode: execErr.code,
              stdout: String(execErr.stdout ?? ""),
              stderr: String(execErr.stderr ?? ""),
            };
          }
          // Spawn failures and timeouts carry host paths and system error text.
          this.reportHostError(request.slug, method, err);
          throw new WidgetHostCallError({
            message: execErr.killed
              ? "Exec command was stopped: it exceeded its time or output limit."
              : "Exec command could not be run on this host.",
          });
        }
      }

      default:
        throw new WidgetHostCallError({ message: "Unknown widget host RPC method." });
    }
  }
}
