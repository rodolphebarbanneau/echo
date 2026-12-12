// oxlint-disable effecttsgo/node-builtin-import -- Subprocess isolation requires native pipes, executable paths and process termination.
// oxlint-disable effecttsgo/global-timers -- Native kill deadlines must outlive a hung widget subprocess and cancel pending fetches.
// oxlint-disable effecttsgo/global-fetch -- The host fetch bridge enforces redirect restrictions and abort deadlines for sandbox requests.
import { epochMillis } from "../time.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as Schema from "effect/Schema";
import {
  WIDGET_LIMITS,
  WidgetUiNode as WidgetUiNodeSchema,
  countWidgetTreeNodes,
  type WidgetCapabilities,
  type WidgetManifest,
  type WidgetSize,
  type WidgetUiNode,
} from "@echo/contracts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);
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
 * that trips the single-instance lock and exits with code 130 (Issue #1).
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
  readonly readEchoState: () => Promise<Record<string, unknown>>;
  readonly readT3State: () => Promise<Record<string, unknown>>;
  readonly callMcpTool?: (
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
}

export interface WidgetExecutionRequest {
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
 * Swappable sandbox interface for executing custom Echo widgets (Spec 8.2, G15).
 */
export interface WidgetSandbox {
  readonly run: (request: WidgetExecutionRequest) => Promise<WidgetExecutionResult>;
}

export interface SubprocessWidgetSandboxOptions {
  readonly scratchDir?: string;
  readonly execPath?: string;
  readonly httpFetcher?: (
    url: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
  ) => Promise<{ readonly status: number; readonly ok: boolean; readonly text: string }>;
}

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
  const clean = ip.trim().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (NodeNet.isIPv4(clean)) {
    return isPrivateOrLoopbackIpv4(clean);
  }
  if (NodeNet.isIPv6(clean)) {
    const groups = parseIpv6Groups(clean);
    if (!groups) return true;
    const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
    // Unspecified :: (0:0:0:0:0:0:0:0)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0) {
      return true;
    }
    // Loopback ::1 (0:0:0:0:0:0:0:1)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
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

/**
 * Validates that a URL is allowlisted by manifest capabilities AND does not resolve to private/loopback IPs (SSRF block).
 */
export async function assertAllowedHttpUrl(
  rawUrl: string,
  allowedOrigins: ReadonlyArray<string>,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid HTTP URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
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
    throw new Error(`HTTP request to "${parsed.origin}" is not declared in approved capabilities.http.`);
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error(`SSRF protection blocked loopback/local host: ${hostname}`);
  }
  if (NodeNet.isIP(hostname) !== 0) {
    if (isPrivateOrLoopbackIp(hostname)) {
      throw new Error(`SSRF protection blocked private/loopback IP: ${hostname}`);
    }
    return parsed;
  }
  const records = await NodeDnsPromises.lookup(hostname, { all: true });
  if (records.length === 0) {
    throw new Error(`DNS lookup returned no addresses for ${hostname}`);
  }
  for (const record of records) {
    if (isPrivateOrLoopbackIp(record.address)) {
      throw new Error(
        `SSRF protection blocked "${hostname}" resolving to private/loopback IP ${record.address}.`,
      );
    }
  }
  return parsed;
}

const MAX_CHILD_STDOUT_BUFFER_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_CHILD_STDERR_BYTES = 64 * 1024; // 64 KB

/**
 * Isolated child-process harness (`--max-old-space-size=32`, minimal OS env, locked-down `vm` realm).
 * Strips TS via `node:module`, bundles local `./` helpers from `msg.files`, brokers capabilities via NDJSON RPC.
 * All widget-facing helpers (`defineWidget`, `ui`, `nav`, `console`, `ctx`) are constructed 100% INSIDE the VM realm;
 * ONLY primitive strings/numbers cross the VM boundary so outer-realm `Function` is never reachable.
 */
const IN_REALM_BOOTSTRAP_SOURCE = `(function() {
  const _sendRpc = globalThis.__echoHostSendRpc;
  const _notifyReadDone = globalThis.__echoHostReadDone;
  delete globalThis.__echoHostSendRpc;
  delete globalThis.__echoHostReadDone;

  const _ObjectFreeze = Object.freeze;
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

  const pendingRpc = new _MapCtor();
  let nextRpcId = 0;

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

  function hostCall(method, params) {
    return new _PromiseCtor((resolve, reject) => {
      const id = ++nextRpcId;
      let reqJson;
      try {
        reqJson = _JSONStringify({ method: _String(method), params: params ?? {} });
      } catch (serErr) {
        reject(new _ErrorCtor(extractErrorMessage(serErr)));
        return;
      }
      _MapSet.call(pendingRpc, id, { resolve, reject });
      const errMsg = _sendRpc(id, reqJson);
      if (typeof errMsg === "string" && errMsg.length > 0) {
        _MapDelete.call(pendingRpc, id);
        reject(new _ErrorCtor(errMsg));
      }
    });
  }

  function deliverRpc(id, responseJson) {
    const entry = _MapGet.call(pendingRpc, id);
    if (!entry) return;
    _MapDelete.call(pendingRpc, id);
    try {
      const parsed = _JSONParse(responseJson);
      if (parsed && parsed.ok) {
        entry.resolve(parsed.value);
      } else {
        entry.reject(new _ErrorCtor(_String((parsed && parsed.error) || "RPC call failed")));
      }
    } catch (parseErr) {
      entry.reject(new _ErrorCtor(extractErrorMessage(parseErr)));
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
  let pendingReadMeta = null;
  let pendingRenderDataJson = "null";
  let pendingRenderOptsJson = "{}";

  function registerWidgetDef(widgetDef) {
    if (!widgetDef || typeof widgetDef.read !== "function" || typeof widgetDef.render !== "function") {
      return "Widget must default-export defineWidget({ read, render }).";
    }
    widgetReadFn = widgetDef.read;
    widgetRenderFn = widgetDef.render;
    return "";
  }

  function prepareRead(metaJson) {
    pendingReadMeta = _JSONParse(metaJson);
  }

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

  function invokeRead() {
    delete globalThis.__echoRunRead;
    let settled = false;
    const finishRead = (errStr, dataJson) => {
      if (settled) return;
      settled = true;
      _notifyReadDone(errStr, dataJson);
    };
    const ctx = buildContext(pendingReadMeta);
    pendingReadMeta = null;
    let readResult;
    try {
      readResult = widgetReadFn(ctx);
    } catch (err) {
      finishRead(extractErrorMessage(err), "");
      return;
    }
    try {
      _PromiseThen.call(
        _PromiseResolve(readResult),
        (val) => {
          try {
            const json = _JSONStringify(val === undefined ? null : val);
            finishRead("", json === undefined ? "null" : json);
          } catch (serErr) {
            finishRead(extractErrorMessage(serErr), "");
          }
        },
        (rejErr) => {
          finishRead(extractErrorMessage(rejErr), "");
        },
      );
    } catch (promErr) {
      finishRead(extractErrorMessage(promErr), "");
    }
  }

  function prepareRender(dataJson, optsJson) {
    pendingRenderDataJson = dataJson;
    pendingRenderOptsJson = optsJson;
  }

  function invokeRender() {
    delete globalThis.__echoRunRender;
    const data = _JSONParse(pendingRenderDataJson);
    const parsedOpts = _JSONParse(pendingRenderOptsJson);
    const renderOpts = _ObjectFreeze({
      size: parsedOpts.size,
      config: _ObjectFreeze({ ...(parsedOpts.config || {}) }),
    });
    const tree = widgetRenderFn(data, renderOpts);
    if (tree !== null && typeof tree === "object" && typeof tree.then === "function") {
      throw new _ErrorCtor("Widget render() must be synchronous and return a WidgetUiNode, not a Promise.");
    }
    const treeJson = _JSONStringify(tree === undefined ? null : tree);
    return treeJson === undefined ? "null" : treeJson;
  }

  return _ObjectFreeze({
    deliverRpc,
    registerWidgetDef,
    prepareRead,
    invokeRead,
    prepareRender,
    invokeRender,
  });
})()`;

const SANDBOX_HARNESS_SOURCE = `
import { stripTypeScriptTypes } from "node:module";
import * as vm from "node:vm";
import * as readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let activeDeliverRpc = null;

function sendResult(payload) {
  const serialized = JSON.stringify({ type: "result", ...payload }) + "\\n";
  return new Promise((resolve) => {
    process.stdout.write(serialized, () => resolve());
  });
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
    "})()"
  );
}

async function runPayload(msg) {
  const startMs = Date.now();
  try {
    let resolveReadDone = null;
    const readDonePromise = new Promise((resolve) => {
      resolveReadDone = resolve;
    });

    const hostSendRpc = (id, reqJson) => {
      try {
        const parsed = JSON.parse(String(reqJson));
        const method = String(parsed?.method ?? "");
        const params =
          parsed?.params && typeof parsed.params === "object" && !Array.isArray(parsed.params)
            ? parsed.params
            : {};
        process.stdout.write(JSON.stringify({ type: "rpc", id: Number(id), method, params }) + "\\n");
        return "";
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    };

    const hostReadDone = (errStr, dataJson) => {
      try {
        if (resolveReadDone) {
          const fn = resolveReadDone;
          resolveReadDone = null;
          fn({ errStr: String(errStr ?? ""), dataJson: String(dataJson ?? "null") });
        }
      } catch {
        // ignore
      }
    };

    // Pure isolated VM realm: zero outer-realm builtins or functions on sandboxGlobals
    const sandboxGlobals = Object.create(null);
    const context = vm.createContext(sandboxGlobals, {
      codeGeneration: { strings: false, wasm: false },
    });

    Object.defineProperty(sandboxGlobals, "__echoHostSendRpc", {
      value: hostSendRpc,
      configurable: true,
      writable: false,
      enumerable: false,
    });
    Object.defineProperty(sandboxGlobals, "__echoHostReadDone", {
      value: hostReadDone,
      configurable: true,
      writable: false,
      enumerable: false,
    });

    let controller;
    try {
      controller = vm.runInContext(IN_REALM_BOOTSTRAP, context, {
        filename: "__echo_bootstrap.js",
        timeout: msg.limits.readCpuMs,
      });
    } finally {
      delete sandboxGlobals.__echoHostSendRpc;
      delete sandboxGlobals.__echoHostReadDone;
    }

    activeDeliverRpc = controller.deliverRpc;

    const jsCode = bundleWidgetFiles(msg.files);
    const script = new vm.Script(jsCode, { filename: msg.slug + "/widget.js" });
    const widgetDef = script.runInContext(context, { timeout: msg.limits.readCpuMs });
    const regError = controller.registerWidgetDef(widgetDef);
    if (regError) {
      throw new Error(regError);
    }

    controller.prepareRead(
      JSON.stringify({
        now: new Date().toISOString(),
        size: msg.size,
        config: msg.config ?? {},
        capabilities: msg.capabilities ?? {},
      }),
    );

    Object.defineProperty(sandboxGlobals, "__echoRunRead", {
      value: controller.invokeRead,
      configurable: true,
      writable: false,
      enumerable: false,
    });
    try {
      vm.runInContext("__echoRunRead()", context, {
        filename: msg.slug + "/read.js",
        timeout: msg.limits.readCpuMs,
      });
    } catch (readErr) {
      const errMsg = readErr instanceof Error ? readErr.message : String(readErr);
      if (/timed out/i.test(errMsg)) {
        throw new Error("Widget read() exceeded the " + msg.limits.readCpuMs + "ms CPU budget.");
      }
      throw readErr;
    } finally {
      delete sandboxGlobals.__echoRunRead;
    }

    const readOutcome = await readDonePromise;
    if (readOutcome.errStr) {
      throw new Error(readOutcome.errStr);
    }
    const dataJson = readOutcome.dataJson || "null";
    if (Buffer.byteLength(dataJson, "utf8") > msg.limits.dataBytes) {
      throw new Error("Widget read() data exceeded the 256 KB limit.");
    }
    const data = JSON.parse(dataJson);

    controller.prepareRender(
      dataJson,
      JSON.stringify({
        size: msg.size,
        config: msg.config ?? {},
      }),
    );

    Object.defineProperty(sandboxGlobals, "__echoRunRender", {
      value: controller.invokeRender,
      configurable: true,
      writable: false,
      enumerable: false,
    });

    let treeJson;
    const renderStart = Date.now();
    try {
      treeJson = vm.runInContext("__echoRunRender()", context, {
        filename: msg.slug + "/render.js",
        timeout: msg.limits.renderMs,
      });
    } catch (renderErr) {
      const errMsg = renderErr instanceof Error ? renderErr.message : String(renderErr);
      if (/timed out/i.test(errMsg)) {
        throw new Error("Widget render() exceeded the " + msg.limits.renderMs + "ms budget.");
      }
      throw renderErr;
    } finally {
      delete sandboxGlobals.__echoRunRender;
    }

    const renderDuration = Date.now() - renderStart;
    if (renderDuration > msg.limits.renderMs) {
      throw new Error("Widget render() exceeded the " + msg.limits.renderMs + "ms budget.");
    }
    const tree = JSON.parse(String(treeJson ?? "null"));

    await sendResult({
      ok: true,
      data,
      tree,
      durationMs: Math.max(1, Date.now() - startMs),
    });
  } catch (err) {
    await sendResult({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Math.max(1, Date.now() - startMs),
    });
  }
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "run") {
    void runPayload(msg).finally(() => process.exit(0));
  } else if (msg.type === "rpc_response") {
    if (activeDeliverRpc) {
      const payloadJson = msg.error
        ? JSON.stringify({ ok: false, error: String(msg.error) })
        : JSON.stringify({ ok: true, value: msg.value });
      activeDeliverRpc(Number(msg.id), payloadJson);
    }
  }
});
`;

/**
 * Default process-isolated + VM-hardened `WidgetSandbox` implementation (Spec 8.2, G15).
 * Runs widget code in a fresh child Node process with `--max-old-space-size=32`, minimal scrubbed OS env,
 * wall-clock kill timeout, VM `codeGeneration: { strings: false, wasm: false }`, and
 * host-enforced capability brokerage (including SSRF private/loopback IP blocking and WidgetUiNode validation).
 */
export class SubprocessWidgetSandbox implements WidgetSandbox {
  private readonly scratchDir: string;
  private readonly execPath: string;
  private readonly harnessPath: string;
  private readonly httpFetcher: NonNullable<SubprocessWidgetSandboxOptions["httpFetcher"]>;

  constructor(options?: string | SubprocessWidgetSandboxOptions) {
    const opts: SubprocessWidgetSandboxOptions =
      typeof options === "string" ? { scratchDir: options } : (options ?? {});
    this.scratchDir = opts.scratchDir ?? NodePath.join(NodeOS.tmpdir(), "echo-widget-sandbox");
    this.execPath = opts.execPath ?? NodeProcess.execPath;
    const hash = NodeCrypto.createHash("sha256").update(SANDBOX_HARNESS_SOURCE).digest("hex").slice(0, 12);
    this.harnessPath = NodePath.join(this.scratchDir, `harness-${hash}.mjs`);
    this.ensureHarnessFile();
    this.httpFetcher =
      opts.httpFetcher ??
      (async (url, headers, signal) => {
        const res = await fetch(url, {
          method: "GET",
          headers,
          redirect: "error", // Prevent open-redirect SSRF bypass
          signal,
        });
        const text = await res.text();
        return { status: res.status, ok: res.ok, text };
      });
  }

  private ensureHarnessFile(): string {
    NodeFS.mkdirSync(this.scratchDir, { recursive: true });
    if (!NodeFS.existsSync(this.harnessPath)) {
      const tmpPath = `${this.harnessPath}.${NodeProcess.pid}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
      try {
        NodeFS.writeFileSync(tmpPath, SANDBOX_HARNESS_SOURCE, "utf8");
        NodeFS.renameSync(tmpPath, this.harnessPath);
      } catch (err) {
        try {
          NodeFS.rmSync(tmpPath, { force: true });
        } catch {
          // ignore temp cleanup failure
        }
        if (!NodeFS.existsSync(this.harnessPath)) {
          throw err;
        }
      }
    }
    return this.harnessPath;
  }

  async run(request: WidgetExecutionRequest): Promise<WidgetExecutionResult> {
    const startMs = epochMillis();
    const harnessPath = this.ensureHarnessFile();
    const emptyCwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-w-run-"));

    try {
      return await new Promise<WidgetExecutionResult>((resolve, reject) => {
        const child = NodeChildProcess.spawn(
          this.execPath,
          ["--max-old-space-size=32", "--disable-warning=ExperimentalWarning", harnessPath],
          {
            cwd: emptyCwd,
            env: buildMinimalChildEnv(),
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        );

        let settled = false;
        let stderrText = "";
        let stdoutBuf = "";
        let diagnosticStdout = "";

        const appendDiagnosticStdout = (text: string) => {
          if (diagnosticStdout.length >= MAX_CHILD_STDERR_BYTES) return;
          const prefix = diagnosticStdout.length > 0 ? "\n" : "";
          diagnosticStdout += `${prefix}${text}`.slice(0, MAX_CHILD_STDERR_BYTES - diagnosticStdout.length);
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

        const wallTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            if (child.exitCode === null && child.signalCode === null) {
              try {
                child.kill("SIGKILL");
              } catch {
                // already exited
              }
            }
            reject(new Error(`Widget "${request.slug}" exceeded wall-clock limit (${WIDGET_LIMITS.readWallMs}ms).`));
          }
        }, WIDGET_LIMITS.readWallMs);

        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(wallTimer);
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill("SIGKILL");
            } catch {
              // already exited
            }
          }
          fn();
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
            finish(() =>
              reject(
                new Error(
                  `Widget sandbox process exited unexpectedly (${exitDescriptor}): ${detailParts.join(" | ") || "no output"}`,
                ),
              ),
            );
          }
        });

        // A multibyte character can straddle pipe chunks in either data or an RPC payload.
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          if (settled) return;
          stdoutBuf += chunk;
          if (Buffer.byteLength(stdoutBuf, "utf8") > MAX_CHILD_STDOUT_BUFFER_BYTES) {
            finish(() =>
              reject(
                new Error(
                  `Widget "${request.slug}" exceeded sandbox IPC buffer limit (${MAX_CHILD_STDOUT_BUFFER_BYTES} bytes).`,
                ),
              ),
            );
            return;
          }
          let newlineIndex = stdoutBuf.indexOf("\n");
          while (newlineIndex !== -1) {
            const line = stdoutBuf.slice(0, newlineIndex).trim();
            stdoutBuf = stdoutBuf.slice(newlineIndex + 1);
            newlineIndex = stdoutBuf.indexOf("\n");
            if (!line) continue;

            let msg: Record<string, unknown>;
            try {
              msg = JSON.parse(line) as Record<string, unknown>;
            } catch {
              appendDiagnosticStdout(line);
              continue;
            }

            if (msg.type === "rpc") {
              void this.handleHostRpc(
                request,
                String(msg.method ?? ""),
                (msg.params as Record<string, unknown>) ?? {},
              )
                .then((value) => {
                  safeWriteStdin(`${JSON.stringify({ type: "rpc_response", id: msg.id, value })}\n`);
                })
                .catch((err) => {
                  safeWriteStdin(
                    `${JSON.stringify({
                      type: "rpc_response",
                      id: msg.id,
                      error: err instanceof Error ? err.message : String(err),
                    })}\n`,
                  );
                });
            } else if (msg.type === "result") {
              if (!msg.ok) {
                finish(() => reject(new Error(String(msg.error ?? "Widget execution failed"))));
                return;
              }
              const rawTreeJson = JSON.stringify(msg.tree ?? null);
              const treeBytes = Buffer.byteLength(rawTreeJson, "utf8");
              if (treeBytes > WIDGET_LIMITS.treeBytes) {
                finish(() =>
                  reject(
                    new Error(
                      `Widget UI tree (${treeBytes} bytes) exceeded the ${WIDGET_LIMITS.treeBytes}-byte limit.`,
                    ),
                  ),
                );
                return;
              }
              let validatedTree: WidgetUiNode;
              try {
                validatedTree = decodeWidgetUiNode(msg.tree);
              } catch (validationErr) {
                finish(() =>
                  reject(
                    new Error(
                      `Widget "${request.slug}" returned an invalid WidgetUiNode tree: ${
                        validationErr instanceof Error ? validationErr.message : String(validationErr)
                      }`,
                    ),
                  ),
                );
                return;
              }
              const nodeCount = countWidgetTreeNodes(validatedTree);
              if (nodeCount > WIDGET_LIMITS.treeNodes) {
                finish(() =>
                  reject(
                    new Error(
                      `Widget UI tree (${nodeCount} nodes) exceeded the ${WIDGET_LIMITS.treeNodes}-node limit.`,
                    ),
                  ),
                );
                return;
              }
              finish(() =>
                resolve({
                  data: msg.data,
                  tree: validatedTree,
                  durationMs: Number(msg.durationMs ?? Math.max(1, epochMillis() - startMs)),
                }),
              );
            }
          }
        });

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
      });
    } finally {
      try {
        NodeFS.rmSync(emptyCwd, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
      } catch {
        // On Windows, a just-killed child process may briefly hold its cwd handle; clean up asynchronously.
        setTimeout(() => {
          try {
            NodeFS.rmSync(emptyCwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
          } catch {
            // ignore temp cleanup failure
          }
        }, 150).unref?.();
      }
    }
  }

  private async handleHostRpc(
    request: WidgetExecutionRequest,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const caps = request.approvedCapabilities;
    switch (method) {
      case "echo.getState": {
        if (!caps.echoRead) throw new Error("Capability 'echoRead' is not approved.");
        return request.bridge.readEchoState();
      }

      case "echo.spaces": {
        if (!caps.echoRead) throw new Error("Capability 'echoRead' is not approved.");
        const state = await request.bridge.readEchoState();
        return Array.isArray(state.spaces) ? state.spaces : [];
      }

      case "echo.goals": {
        if (!caps.echoRead) throw new Error("Capability 'echoRead' is not approved.");
        const state = await request.bridge.readEchoState();
        return Array.isArray(state.goals) ? state.goals : [];
      }

      case "echo.checks": {
        if (!caps.echoRead) throw new Error("Capability 'echoRead' is not approved.");
        const state = await request.bridge.readEchoState();
        return Array.isArray(state.checks) ? state.checks : [];
      }

      case "echo.actions": {
        if (!caps.echoRead) throw new Error("Capability 'echoRead' is not approved.");
        const state = await request.bridge.readEchoState();
        const actions = Array.isArray(state.actions) ? state.actions : [];
        const statusFilter = typeof params.status === "string" && params.status.length > 0 ? params.status : null;
        if (!statusFilter) return actions;
        return actions.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly status?: unknown }).status === statusFilter,
        );
      }

      case "t3.getState": {
        if (!caps.t3Read) throw new Error("Capability 't3Read' is not approved.");
        return request.bridge.readT3State();
      }

      case "t3.threads": {
        if (!caps.t3Read) throw new Error("Capability 't3Read' is not approved.");
        const state = await request.bridge.readT3State();
        const threads = Array.isArray(state.threads) ? state.threads : [];
        const statusFilter = typeof params.status === "string" && params.status.length > 0 ? params.status : null;
        if (!statusFilter) return threads;
        return threads.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly status?: unknown }).status === statusFilter,
        );
      }

      case "t3.pullRequests": {
        if (!caps.t3Read) throw new Error("Capability 't3Read' is not approved.");
        const state = await request.bridge.readT3State();
        const prs = Array.isArray(state.pullRequests) ? state.pullRequests : [];
        const stateFilter = typeof params.state === "string" && params.state.length > 0 ? params.state : null;
        if (!stateFilter) return prs;
        return prs.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly state?: unknown }).state === stateFilter,
        );
      }

      case "t3.issues": {
        if (!caps.t3Read) throw new Error("Capability 't3Read' is not approved.");
        const state = await request.bridge.readT3State();
        const issues = Array.isArray(state.issues) ? state.issues : [];
        const stateFilter = typeof params.state === "string" && params.state.length > 0 ? params.state : null;
        if (!stateFilter) return issues;
        return issues.filter(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as { readonly state?: unknown }).state === stateFilter,
        );
      }

      case "t3.usage": {
        if (!caps.t3Read) throw new Error("Capability 't3Read' is not approved.");
        const state = await request.bridge.readT3State();
        return Array.isArray(state.usage) ? state.usage : [];
      }

      case "t3.environments": {
        if (!caps.t3Read) throw new Error("Capability 't3Read' is not approved.");
        const t3State = await request.bridge.readT3State();
        if (Array.isArray(t3State.environments)) {
          return t3State.environments;
        }
        const echoState = await request.bridge.readEchoState();
        return Array.isArray(echoState.environments) ? echoState.environments : [];
      }

      case "http.get":
      case "http.getJson":
      case "http.getText": {
        const allowed = caps.http ?? [];
        const rawUrl = String(params.url ?? "");
        const url = await assertAllowedHttpUrl(rawUrl, allowed);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5_000);
        try {
          const headers =
            params.headers && typeof params.headers === "object" && !Array.isArray(params.headers)
              ? (params.headers as Record<string, string>)
              : {};
          const res = await this.httpFetcher(url, headers, controller.signal);
          if (Buffer.byteLength(res.text, "utf8") > WIDGET_LIMITS.dataBytes) {
            throw new Error("HTTP response exceeded widget data limit.");
          }
          if (method === "http.get") {
            return { status: res.status, text: res.text };
          }
          if (!res.ok) {
            throw new Error(`HTTP ${res.status} from ${url.origin}`);
          }
          return method === "http.getJson" ? JSON.parse(res.text) : res.text;
        } finally {
          clearTimeout(timer);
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
          throw new Error(
            `MCP tool "${server}:${tool}" is not declared in approved capabilities.mcp.`,
          );
        }
        if (!request.bridge.callMcpTool) {
          throw new Error(
            `MCP tool bridge is not configured on this host (cannot call "${server}:${tool}").`,
          );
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
          throw new Error(
            `Exec command "${command} ${args.join(" ")}" is not in the approved capabilities.exec allowlist.`,
          );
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
          });
          return { exitCode: 0, stdout, stderr };
        } catch (err) {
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
          throw err;
        }
      }

      default:
        throw new Error(`Unknown widget host RPC method: ${method}`);
    }
  }
}
