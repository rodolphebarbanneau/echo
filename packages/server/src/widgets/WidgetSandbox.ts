import { execFile, spawn } from "node:child_process";
import * as Dns from "node:dns/promises";
import * as Net from "node:net";
import * as Os from "node:os";
import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Crypto from "node:crypto";
import { promisify } from "node:util";
import {
  WIDGET_LIMITS,
  countWidgetTreeNodes,
  type WidgetCapabilities,
  type WidgetManifest,
  type WidgetSize,
  type WidgetUiNode,
} from "@echo/contracts";

const execFileAsync = promisify(execFile);

export interface WidgetHostBridge {
  readonly readEchoState: () => Promise<Record<string, unknown>>;
  readonly readT3State: () => Promise<Record<string, unknown>>;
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

/**
 * Checks whether an IPv4 or IPv6 address is loopback, private, link-local, or reserved (SSRF protection).
 */
export function isPrivateOrLoopbackIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, "");
  if (Net.isIPv4(normalized)) {
    const parts = normalized.split(".").map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
    return false;
  }
  if (Net.isIPv6(normalized)) {
    const lower = normalized.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA fc00::/7
    if (lower.startsWith("fe80") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
      return true; // link-local fe80::/10
    }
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
      return a.origin === parsed.origin && parsed.href.startsWith(entry);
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
  if (Net.isIP(hostname) !== 0) {
    if (isPrivateOrLoopbackIp(hostname)) {
      throw new Error(`SSRF protection blocked private/loopback IP: ${hostname}`);
    }
    return parsed;
  }
  const records = await Dns.lookup(hostname, { all: true });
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

/**
 * Worker script executed inside an isolated Node child process (`--max-old-space-size=32`, empty `env: {}`).
 * User widget code runs inside a locked-down `vm.createContext` with ZERO ambient authority:
 * no `process`, no `require`, no `fs`, no `net`, no `fetch`, no `Buffer`, no `globalThis.process`.
 * Capability calls go strictly over NDJSON stdin/stdout RPC to the host broker.
 */
const SANDBOX_HARNESS_SOURCE = `
import * as vm from "node:vm";
import * as readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pendingRpc = new Map();
let rpcSeq = 0;

function hostCall(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++rpcSeq;
    pendingRpc.set(id, { resolve, reject });
    process.stdout.write(JSON.stringify({ type: "rpc", id, method, params }) + "\\n");
  });
}

function sendResult(payload) {
  process.stdout.write(JSON.stringify({ type: "result", ...payload }) + "\\n");
}

function makeUiHelpers() {
  return Object.freeze({
    stack: (children, opts) => ({
      type: "stack",
      direction: opts?.direction ?? "vertical",
      ...(opts?.gap ? { gap: opts.gap } : {}),
      children,
    }),
    row: (children, gap) => ({
      type: "stack",
      direction: "horizontal",
      ...(gap ? { gap } : {}),
      children,
    }),
    stat: (value, label, opts) => ({ type: "stat", value, label, ...(opts ?? {}) }),
    kv: (items) => ({ type: "kv", items }),
    list: (items) => ({ type: "list", items }),
    table: (columns, rows) => ({ type: "table", columns, rows }),
    timeline: (items) => ({ type: "timeline", items }),
    chart: (variant, values, opts) => ({ type: "chart", variant, values, ...(opts ?? {}) }),
    badge: (label, tone = "neutral") => ({ type: "badge", label, tone }),
    progress: (label, value, detail) => ({
      type: "progress",
      label,
      value,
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
  });
}

function makeNavHelpers() {
  return Object.freeze({
    openThread: (environmentId, threadId) => ({ kind: "open_thread", threadRef: { environmentId, threadId } }),
    openAction: (actionId) => ({ kind: "open_action", actionId }),
    openGoal: (echoProjectId, goalId) => ({ kind: "open_goal", echoProjectId, goalId }),
    openUrl: (url) => ({ kind: "open_url", url }),
    refresh: () => ({ kind: "refresh" }),
    askOrchestrator: (prompt) => ({ kind: "ask_orchestrator", prompt }),
  });
}

function transpileWidgetCode(rawSource) {
  // Strip ESM imports from @echo/widget-sdk and TS type annotations cleanly for sandbox execution
  let code = rawSource
    .replace(/^\\s*import\\s+type\\s+[\\s\\S]*?from\\s+["'][^"']+["'];?\\s*$/gm, "")
    .replace(/^\\s*import\\s+[\\s\\S]*?from\\s+["']@echo\\/widget-sdk["'];?\\s*$/gm, "")
    .replace(/^\\s*export\\s+default\\s+/m, "const __widgetExport = ");
  // Reject any remaining import statements (widgets cannot import arbitrary host modules)
  if (/^\\s*import\\s+/m.test(code)) {
    throw new Error("Custom widgets may only import from '@echo/widget-sdk'.");
  }
  return code + "\\n__widgetExport;";
}

async function runPayload(msg) {
  const startMs = Date.now();
  try {
    const entrySource =
      msg.files["index.ts"] ??
      msg.files["index.tsx"] ??
      msg.files["index.js"] ??
      msg.files["widget.tsx"] ??
      msg.files["widget.ts"] ??
      msg.files["widget.js"];
    if (!entrySource) {
      throw new Error("Widget bundle is missing index.ts / widget.tsx entry file.");
    }
    const ui = makeUiHelpers();
    const nav = makeNavHelpers();
    const defineWidget = (def) => def;

    // Isolated VM realm with zero ambient Node globals (no process, require, fetch, Buffer, fs, net)
    const sandboxGlobals = Object.create(null);
    sandboxGlobals.defineWidget = defineWidget;
    sandboxGlobals.ui = ui;
    sandboxGlobals.nav = nav;
    sandboxGlobals.JSON = JSON;
    sandboxGlobals.Math = Math;
    sandboxGlobals.Date = Date;
    sandboxGlobals.Array = Array;
    sandboxGlobals.Object = Object;
    sandboxGlobals.String = String;
    sandboxGlobals.Number = Number;
    sandboxGlobals.Boolean = Boolean;
    sandboxGlobals.RegExp = RegExp;
    sandboxGlobals.Map = Map;
    sandboxGlobals.Set = Set;
    sandboxGlobals.Promise = Promise;
    sandboxGlobals.Error = Error;
    sandboxGlobals.TypeError = TypeError;
    sandboxGlobals.URL = URL;
    sandboxGlobals.URLSearchParams = URLSearchParams;
    sandboxGlobals.Intl = Intl;
    sandboxGlobals.console = Object.freeze({ log() {}, warn() {}, error() {} });

    const context = vm.createContext(sandboxGlobals, {
      codeGeneration: { strings: false, wasm: false },
    });

    const jsCode = transpileWidgetCode(entrySource);
    const script = new vm.Script(jsCode, { filename: msg.slug + "/widget.js" });
    const widgetDef = script.runInContext(context, { timeout: msg.limits.readCpuMs });

    if (!widgetDef || typeof widgetDef.read !== "function" || typeof widgetDef.render !== "function") {
      throw new Error("Widget must default-export defineWidget({ read, render }).");
    }

    const ctx = Object.freeze({
      size: msg.size,
      config: Object.freeze({ ...(msg.config ?? {}) }),
      echo: msg.capabilities.echoRead
        ? Object.freeze({
            getState: () => hostCall("echo.getState", {}),
          })
        : undefined,
      t3: msg.capabilities.t3Read
        ? Object.freeze({
            getState: () => hostCall("t3.getState", {}),
          })
        : undefined,
      http: (msg.capabilities.http?.length ?? 0) > 0
        ? Object.freeze({
            getJson: (url, headers) => hostCall("http.getJson", { url, headers }),
            getText: (url, headers) => hostCall("http.getText", { url, headers }),
          })
        : undefined,
      exec: (msg.capabilities.exec?.length ?? 0) > 0
        ? Object.freeze({
            run: (command, args) => hostCall("exec.run", { command, args }),
          })
        : undefined,
    });

    const data = await widgetDef.read(ctx);
    const dataJson = JSON.stringify(data ?? null);
    if (Buffer.byteLength(dataJson, "utf8") > msg.limits.dataBytes) {
      throw new Error("Widget read() data exceeded the 256 KB limit.");
    }

    const renderStart = Date.now();
    const tree = widgetDef.render(data, ctx);
    const renderDuration = Date.now() - renderStart;
    if (renderDuration > msg.limits.renderMs) {
      throw new Error("Widget render() exceeded the " + msg.limits.renderMs + "ms budget.");
    }

    sendResult({
      ok: true,
      data,
      tree,
      durationMs: Math.max(1, Date.now() - startMs),
    });
  } catch (err) {
    sendResult({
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
    void runPayload(msg).then(() => process.exit(0));
  } else if (msg.type === "rpc_response") {
    const entry = pendingRpc.get(msg.id);
    if (entry) {
      pendingRpc.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error));
      else entry.resolve(msg.value);
    }
  }
});
`;

/**
 * Default process-isolated + VM-hardened `WidgetSandbox` implementation (Spec 8.2, G15).
 * Runs widget code in a fresh child Node process with `--max-old-space-size=32`, empty env,
 * wall-clock kill timeout, VM `codeGeneration: { strings: false, wasm: false }`, and
 * host-enforced capability brokerage (including SSRF private/loopback IP blocking).
 */
export class SubprocessWidgetSandbox implements WidgetSandbox {
  private readonly harnessPath: string;

  constructor(scratchDir?: string) {
    const dir = scratchDir ?? Path.join(Os.tmpdir(), "echo-widget-sandbox");
    Fs.mkdirSync(dir, { recursive: true });
    const hash = Crypto.createHash("sha256").update(SANDBOX_HARNESS_SOURCE).digest("hex").slice(0, 12);
    this.harnessPath = Path.join(dir, `harness-${hash}.mjs`);
    if (!Fs.existsSync(this.harnessPath)) {
      Fs.writeFileSync(this.harnessPath, SANDBOX_HARNESS_SOURCE, "utf8");
    }
  }

  async run(request: WidgetExecutionRequest): Promise<WidgetExecutionResult> {
    const startMs = Date.now();
    const emptyCwd = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-w-run-"));

    try {
      return await new Promise<WidgetExecutionResult>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [`--max-old-space-size=32`, this.harnessPath],
          {
            cwd: emptyCwd,
            env: {}, // Zero ambient secrets or PATH leaked to sandbox process
            stdio: ["pipe", "pipe", "pipe"],
          },
        );

        let settled = false;
        let stderrText = "";
        let stdoutBuf = "";

        const wallTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            child.kill("SIGKILL");
            reject(new Error(`Widget "${request.slug}" exceeded wall-clock limit (${WIDGET_LIMITS.readWallMs}ms).`));
          }
        }, WIDGET_LIMITS.readWallMs);

        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(wallTimer);
          try {
            child.kill("SIGKILL");
          } catch {
            // already exited
          }
          fn();
        };

        child.stderr.on("data", (chunk: Buffer) => {
          stderrText += chunk.toString("utf8");
        });

        child.on("error", (err) => {
          finish(() => reject(err));
        });

        child.on("close", (code) => {
          if (!settled) {
            finish(() =>
              reject(
                new Error(
                  `Widget sandbox process exited unexpectedly (code=${code ?? "null"}): ${stderrText.trim() || "no output"}`,
                ),
              ),
            );
          }
        });

        child.stdout.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf8");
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
              continue;
            }

            if (msg.type === "rpc") {
              void this.handleHostRpc(
                request,
                String(msg.method ?? ""),
                (msg.params as Record<string, unknown>) ?? {},
              )
                .then((value) => {
                  if (!settled && child.stdin.writable) {
                    child.stdin.write(`${JSON.stringify({ type: "rpc_response", id: msg.id, value })}\n`);
                  }
                })
                .catch((err) => {
                  if (!settled && child.stdin.writable) {
                    child.stdin.write(
                      `${JSON.stringify({
                        type: "rpc_response",
                        id: msg.id,
                        error: err instanceof Error ? err.message : String(err),
                      })}\n`,
                    );
                  }
                });
            } else if (msg.type === "result") {
              if (!msg.ok) {
                finish(() => reject(new Error(String(msg.error ?? "Widget execution failed"))));
                return;
              }
              const tree = msg.tree as WidgetUiNode;
              const treeBytes = Buffer.byteLength(JSON.stringify(tree ?? null), "utf8");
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
              const nodeCount = tree ? countWidgetTreeNodes(tree) : 0;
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
                  tree,
                  durationMs: Number(msg.durationMs ?? Math.max(1, Date.now() - startMs)),
                }),
              );
            }
          }
        });

        child.stdin.write(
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
        Fs.rmSync(emptyCwd, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
      } catch {
        // On Windows, a just-killed child process may briefly hold its cwd handle; clean up asynchronously.
        setTimeout(() => {
          try {
            Fs.rmSync(emptyCwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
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

      case "t3.getState": {
        if (!caps.t3Read) throw new Error("Capability 't3Read' is not approved.");
        return request.bridge.readT3State();
      }

      case "http.getJson":
      case "http.getText": {
        const allowed = caps.http ?? [];
        const rawUrl = String(params.url ?? "");
        const url = await assertAllowedHttpUrl(rawUrl, allowed);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5_000);
        try {
          const headers =
            params.headers && typeof params.headers === "object"
              ? (params.headers as Record<string, string>)
              : {};
          const res = await fetch(url, {
            method: "GET",
            headers,
            redirect: "error", // Prevent open-redirect SSRF bypass
            signal: controller.signal,
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status} from ${url.origin}`);
          }
          const text = await res.text();
          if (Buffer.byteLength(text, "utf8") > WIDGET_LIMITS.dataBytes) {
            throw new Error("HTTP response exceeded widget data limit.");
          }
          return method === "http.getJson" ? JSON.parse(text) : text;
        } finally {
          clearTimeout(timer);
        }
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
        // Strictly non-shell execution (shell: false) with exact approved command & args
        const { stdout, stderr } = await execFileAsync(matched.command, [...matched.args], {
          shell: false,
          timeout: matched.timeoutMs,
          maxBuffer: matched.maxOutputBytes,
          encoding: "utf8",
        });
        return { exitCode: 0, stdout, stderr };
      }

      default:
        throw new Error(`Unknown widget host RPC method: ${method}`);
    }
  }
}
