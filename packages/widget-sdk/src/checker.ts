// oxlint-disable effecttsgo/node-builtin-import -- Synchronous filesystem and VM operations implement the standalone Node checker.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import * as Schema from "effect/Schema";
import {
  WIDGET_LIMITS,
  WidgetManifest,
  WidgetUiNode,
  countWidgetTreeNodes,
  type WidgetCheckResult,
  type WidgetSize,
} from "@echo/contracts";

const decodeManifest = Schema.decodeUnknownSync(WidgetManifest);
const decodeUiNode = Schema.decodeUnknownSync(WidgetUiNode);

const ENTRY_CANDIDATES = [
  "index.ts",
  "index.tsx",
  "index.js",
  "widget.tsx",
  "widget.ts",
  "widget.js",
] as const;

const ALL_WIDGET_SIZES: ReadonlyArray<WidgetSize> = ["s", "l", "xl"];

export interface CheckWidgetOptions {
  readonly sampleData?: unknown;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly sizes?: ReadonlyArray<WidgetSize>;
  readonly readTimeoutMs?: number;
}

function defaultDryRunSampleData(): Record<string, unknown> {
  return {
    ok: true,
    count: 0,
    total: 0,
    checkedAt: "2026-01-01T00:00:00.000Z",
    config: {},
    spaces: [],
    goals: [],
    checks: [],
    actions: [],
    threads: [],
    prs: [],
    pullRequests: [],
    issues: [],
    usage: [],
    environments: [],
    items: [],
    entries: [],
    rows: [],
  };
}

export function validateWidgetManifestJson(rawJson: string): {
  readonly manifest: WidgetManifest | null;
  readonly errors: ReadonlyArray<string>;
} {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const manifest = decodeManifest(parsed);
    const errors: Array<string> = [];
    if (!manifest.sizes.includes(manifest.defaultSize)) {
      errors.push(`defaultSize "${manifest.defaultSize}" must be included in sizes`);
    }
    return { manifest: errors.length === 0 ? manifest : null, errors };
  } catch (error) {
    return {
      manifest: null,
      errors: [`Invalid widget.json: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
}

export function validateWidgetTree(tree: unknown): ReadonlyArray<string> {
  try {
    const decoded = decodeUiNode(tree);
    const serialized = JSON.stringify(tree);
    const errors: Array<string> = [];
    if (Buffer.byteLength(serialized, "utf8") > WIDGET_LIMITS.treeBytes) {
      errors.push(`Widget tree exceeds ${WIDGET_LIMITS.treeBytes} bytes`);
    }
    const nodes = countWidgetTreeNodes(decoded);
    if (nodes > WIDGET_LIMITS.treeNodes) {
      errors.push(`Widget tree has ${nodes} nodes (limit ${WIDGET_LIMITS.treeNodes})`);
    }
    return errors;
  } catch (error) {
    return [`Invalid widget UI tree: ${error instanceof Error ? error.message : String(error)}`];
  }
}

function resolveLocalModulePath(
  fromFile: string,
  specifier: string,
  files: Readonly<Record<string, string>>,
): string {
  if (specifier === "@echo/widget-sdk") {
    return "@echo/widget-sdk";
  }
  if (specifier.includes("\\") || specifier.includes("\0")) {
    throw new Error(`Disallowed import path in widget: "${specifier}"`);
  }
  const rawSegments = specifier.split("/");
  if (rawSegments.includes("..")) {
    throw new Error(
      `Custom widgets may only import from '@echo/widget-sdk' or local './...' helper files (path traversal '..' blocked: "${specifier}").`,
    );
  }
  if (!specifier.startsWith("./")) {
    throw new Error(
      `Custom widgets may only import from '@echo/widget-sdk' or local './...' helper files (blocked: "${specifier}").`,
    );
  }

  const fromDirParts = fromFile.includes("/") ? fromFile.split("/").slice(0, -1) : [];
  const relParts = specifier
    .slice(2)
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== ".");
  const basePath = [...fromDirParts, ...relParts].join("/");

  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}/index.ts`,
    `${basePath}/index.js`,
  ];
  for (const candidate of candidates) {
    if (Object.prototype.hasOwnProperty.call(files, candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Local widget helper module not found: "${specifier}" (imported from "${fromFile}")`,
  );
}

function mapImportBindings(specList: string): string {
  const out: Array<string> = [];
  for (const part of specList.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u.exec(trimmed);
    if (match) {
      out.push(match[2] ? `${match[1]}: ${match[2]}` : match[1]!);
    }
  }
  return out.join(", ");
}

function parseExportList(
  specList: string,
): Array<{ readonly local: string; readonly exported: string }> {
  const out: Array<{ readonly local: string; readonly exported: string }> = [];
  for (const part of specList.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u.exec(trimmed);
    if (match) {
      out.push({ local: match[1]!, exported: match[2] ?? match[1]! });
    }
  }
  return out;
}

function transformSingleModule(
  fileName: string,
  rawSource: string,
  files: Readonly<Record<string, string>>,
): { readonly code: string; readonly dependencies: ReadonlyArray<string> } {
  const jsSource = NodeModule.stripTypeScriptTypes(rawSource, { mode: "strip" });
  const deps = new Set<string>();
  const namedExports = new Set<string>();
  let importSeq = 0;

  const track = (specifier: string): string => {
    const resolved = resolveLocalModulePath(fileName, specifier, files);
    if (resolved !== "@echo/widget-sdk") {
      deps.add(resolved);
    }
    return resolved;
  };

  let code = jsSource;

  // 1. Rewrite import statements (supports indentation & multiple statements per line under strip mode)
  code = code.replace(
    /(^|;)[ \t]*import\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, spec: string) => `${sep}__echoImport(${JSON.stringify(track(spec))});\n`,
  );
  code = code.replace(
    /(^|;)[ \t]*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, ns: string, spec: string) =>
      `${sep}const ${ns} = __echoImport(${JSON.stringify(track(spec))});\n`,
  );
  code = code.replace(
    /(^|;)[ \t]*import\s+([A-Za-z_$][\w$]*)\s*,\s*\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, def: string, ns: string, spec: string) =>
      `${sep}const ${ns} = __echoImport(${JSON.stringify(track(spec))}); const ${def} = ${ns}.default;\n`,
  );
  code = code.replace(
    /(^|;)[ \t]*import\s+([A-Za-z_$][\w$]*)\s*,\s*\{([\s\S]*?)\}\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, def: string, bindings: string, spec: string) => {
      const tmp = `__imp_${++importSeq}`;
      const mapped = mapImportBindings(bindings);
      const named = mapped ? ` const { ${mapped} } = ${tmp};` : "";
      return `${sep}const ${tmp} = __echoImport(${JSON.stringify(track(spec))}); const ${def} = ${tmp}.default;${named}\n`;
    },
  );
  code = code.replace(
    /(^|;)[ \t]*import\s+\{([\s\S]*?)\}\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, bindings: string, spec: string) => {
      const resolved = JSON.stringify(track(spec));
      const mapped = mapImportBindings(bindings);
      return mapped
        ? `${sep}const { ${mapped} } = __echoImport(${resolved});\n`
        : `${sep}__echoImport(${resolved});\n`;
    },
  );
  code = code.replace(
    /(^|;)[ \t]*import\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, def: string, spec: string) =>
      `${sep}const ${def} = __echoImport(${JSON.stringify(track(spec))}).default;\n`,
  );

  // Reject any remaining import statements
  if (/(?:^|;)[ \t]*import\s+(?!\()/mu.test(code)) {
    throw new Error(
      "Custom widgets may only import from '@echo/widget-sdk' or local './...' helper files.",
    );
  }

  // 2. Rewrite export statements
  code = code.replace(/(^|;)[ \t]*export\s+default\s+/gmu, "$1__exports.default = ");
  code = code.replace(
    /(^|;)[ \t]*export\s+\*\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, spec: string) =>
      `${sep}Object.assign(__exports, __echoImport(${JSON.stringify(track(spec))}));\n`,
  );
  code = code.replace(
    /(^|;)[ \t]*export\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, ns: string, spec: string) =>
      `${sep}__exports.${ns} = __echoImport(${JSON.stringify(track(spec))});\n`,
  );
  code = code.replace(
    /(^|;)[ \t]*export\s+\{([\s\S]*?)\}\s+from\s+["']([^"']+)["'][ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, specs: string, spec: string) => {
      const tmp = `__re_${++importSeq}`;
      const entries = parseExportList(specs);
      const assigns = entries.map((e) => `__exports.${e.exported} = ${tmp}.${e.local};`).join(" ");
      return `${sep}const ${tmp} = __echoImport(${JSON.stringify(track(spec))}); ${assigns}\n`;
    },
  );
  code = code.replace(
    /(^|;)[ \t]*export\s+\{([\s\S]*?)\}[ \t]*(?:;|(?=\r?\n|$))/gmu,
    (_m, sep: string, specs: string) => {
      const entries = parseExportList(specs);
      return `${sep}${entries.map((e) => `__exports.${e.exported} = ${e.local};`).join(" ")}\n`;
    },
  );
  code = code.replace(
    /(^|;)[ \t]*export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)\b/gmu,
    (_m, sep: string, asyncKw: string | undefined, name: string) => {
      namedExports.add(name);
      return `${sep}${asyncKw ?? ""}function ${name}`;
    },
  );
  code = code.replace(
    /(^|;)[ \t]*export\s+class\s+([A-Za-z_$][\w$]*)\b/gmu,
    (_m, sep: string, name: string) => {
      namedExports.add(name);
      return `${sep}class ${name}`;
    },
  );
  code = code.replace(
    /(^|;)[ \t]*export\s+(const|let|var)\s+\{([^}]+)\}/gmu,
    (_m, sep: string, kind: string, bindings: string) => {
      for (const part of bindings.split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const colonIdx = trimmed.indexOf(":");
        const target = (colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : trimmed)
          .split("=")[0]
          ?.trim();
        if (target && /^[A-Za-z_$][\w$]*$/u.test(target)) {
          namedExports.add(target);
        }
      }
      return `${sep}${kind} {${bindings}}`;
    },
  );
  code = code.replace(
    /(^|;)[ \t]*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)\b/gmu,
    (_m, sep: string, kind: string, name: string) => {
      namedExports.add(name);
      return `${sep}${kind} ${name}`;
    },
  );

  if (namedExports.size > 0) {
    const tail = [...namedExports].map((name) => `__exports.${name} = ${name};`).join("\n");
    code = `${code}\n${tail}`;
  }

  return { code, dependencies: [...deps] };
}

export function bundleWidgetFilesForVm(files: Readonly<Record<string, string>>): {
  readonly entryFile: string;
  readonly bundledScript: string;
} {
  const entryFile = ENTRY_CANDIDATES.find((candidate) =>
    Object.prototype.hasOwnProperty.call(files, candidate),
  );
  if (!entryFile) {
    throw new Error("Missing required entrypoint: index.ts or widget.tsx");
  }

  const compiled = new Map<string, string>();
  const queue: Array<string> = [entryFile];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (compiled.has(current)) continue;
    const raw = files[current];
    if (raw === undefined) {
      throw new Error(`Missing widget source file: ${current}`);
    }
    const result = transformSingleModule(current, raw, files);
    compiled.set(current, result.code);
    for (const dep of result.dependencies) {
      if (!compiled.has(dep)) {
        queue.push(dep);
      }
    }
  }

  const factoryEntries = [...compiled.entries()]
    .map(
      ([fileName, body]) =>
        `${JSON.stringify(fileName)}: function(__echoImport, __exports) {\n${body}\n}`,
    )
    .join(",\n");

  const bundledScript = `(function() {
  const __sdk = Object.freeze({ defineWidget, ui, nav });
  const __factories = {\n${factoryEntries}\n  };
  const __cache = Object.create(null);
  function __echoImport(spec) {
    if (spec === "@echo/widget-sdk") return __sdk;
    if (Object.prototype.hasOwnProperty.call(__cache, spec)) {
      return __cache[spec];
    }
    if (!Object.prototype.hasOwnProperty.call(__factories, spec)) {
      throw new Error("Local widget module not found: " + spec);
    }
    const exportsObj = Object.create(null);
    __cache[spec] = exportsObj;
    __factories[spec](__echoImport, exportsObj);
    return exportsObj;
  }
  return __echoImport(${JSON.stringify(entryFile)}).default;
})()`;

  return { entryFile, bundledScript };
}

interface DryRunVmController {
  readonly registerWidgetDef: (widgetDef: unknown) => string;
  readonly prepareRead: (metaJson: string) => void;
  readonly invokeRead: () => void;
  readonly prepareRender: (dataJson: string, optsJson: string) => void;
  readonly invokeRender: () => string;
}

const IN_REALM_CHECKER_BOOTSTRAP = `(function() {
  const _notifyReadDone = globalThis.__echoCheckReadDone;
  delete globalThis.__echoCheckReadDone;

  const _ObjectFreeze = Object.freeze;
  const _PromiseResolve = Promise.resolve.bind(Promise);
  const _PromiseThen = Promise.prototype.then;
  const _JSONParse = JSON.parse;
  const _JSONStringify = JSON.stringify;
  const _ErrorCtor = Error;
  const _String = String;
  const _MathMax = Math.max;
  const _MathMin = Math.min;
  const _ArrayFrom = Array.from;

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

  function buildMockContext(meta) {
    const caps = meta.capabilities || {};
    const frozenConfig = _ObjectFreeze({ ...(meta.config || {}) });
    return _ObjectFreeze({
      now: meta.now,
      size: meta.size,
      config: frozenConfig,
      echo: caps.echoRead
        ? _ObjectFreeze({
            spaces: () => _PromiseResolve([]),
            goals: () => _PromiseResolve([]),
            checks: () => _PromiseResolve([]),
            actions: () => _PromiseResolve([]),
            getState: () => _PromiseResolve({ spaces: [], goals: [], checks: [], actions: [] }),
          })
        : undefined,
      t3: caps.t3Read
        ? _ObjectFreeze({
            threads: () => _PromiseResolve([]),
            pullRequests: () => _PromiseResolve([]),
            issues: () => _PromiseResolve([]),
            usage: () => _PromiseResolve([]),
            environments: () => _PromiseResolve([]),
            getState: () =>
              _PromiseResolve({
                threads: [],
                pullRequests: [],
                issues: [],
                usage: [],
                environments: [],
              }),
          })
        : undefined,
      http: (caps.http?.length ?? 0) > 0
        ? _ObjectFreeze({
            get: () => _PromiseResolve(_ObjectFreeze({ status: 200, text: "{}", json: () => ({}) })),
            getJson: () => _PromiseResolve({}),
            getText: () => _PromiseResolve(""),
          })
        : undefined,
      mcp: (caps.mcp?.length ?? 0) > 0
        ? _ObjectFreeze({
            call: () => _PromiseResolve(null),
          })
        : undefined,
      exec: (caps.exec?.length ?? 0) > 0
        ? _ObjectFreeze({
            run: () => _PromiseResolve({ exitCode: 0, stdout: "", stderr: "" }),
          })
        : undefined,
    });
  }

  function invokeRead() {
    delete globalThis.__echoCheckRunRead;
    let settled = false;
    const finishRead = (errStr, dataJson) => {
      if (settled) return;
      settled = true;
      if (typeof _notifyReadDone === "function") {
        _notifyReadDone(errStr, dataJson);
      }
    };
    const ctx = buildMockContext(pendingReadMeta || {});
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
    delete globalThis.__echoCheckRunRender;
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
    registerWidgetDef,
    prepareRead,
    invokeRead,
    prepareRender,
    invokeRender,
  });
})()`;

function createDryRunVmContext(onReadDone?: (errStr: string, dataJson: string) => void): {
  readonly sandboxGlobals: Record<string, unknown>;
  readonly context: NodeVM.Context;
  readonly controller: DryRunVmController;
} {
  // Pure isolated VM realm with ZERO outer-realm builtins or functions on sandboxGlobals
  const sandboxGlobals: Record<string, unknown> = Object.create(null);
  const context = NodeVM.createContext(sandboxGlobals, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });

  const safeNotify = (errStr: string, dataJson: string): void => {
    try {
      onReadDone?.(String(errStr ?? ""), String(dataJson ?? "null"));
    } catch {
      // never throw outer Error into VM realm
    }
  };

  Object.defineProperty(sandboxGlobals, "__echoCheckReadDone", {
    value: safeNotify,
    configurable: true,
    writable: false,
    enumerable: false,
  });

  let controller: DryRunVmController;
  try {
    controller = NodeVM.runInContext(IN_REALM_CHECKER_BOOTSTRAP, context, {
      filename: "__echo_check_bootstrap.js",
      timeout: WIDGET_LIMITS.readCpuMs,
    }) as DryRunVmController;
  } finally {
    delete sandboxGlobals.__echoCheckReadDone;
  }

  return { sandboxGlobals, context, controller };
}

function runRenderDryRun(
  controller: DryRunVmController,
  sandboxGlobals: Record<string, unknown>,
  context: NodeVM.Context,
  data: unknown,
  size: WidgetSize,
  config: Readonly<Record<string, unknown>>,
): unknown {
  controller.prepareRender(
    JSON.stringify(data === undefined ? null : data),
    JSON.stringify({ size, config }),
  );
  Object.defineProperty(sandboxGlobals, "__echoCheckRunRender", {
    value: controller.invokeRender,
    configurable: true,
    writable: false,
    enumerable: false,
  });
  try {
    const treeJson = NodeVM.runInContext("__echoCheckRunRender()", context, {
      filename: `widget-check-render-${size}.js`,
      timeout: WIDGET_LIMITS.renderMs,
    }) as string;
    return JSON.parse(String(treeJson ?? "null")) as unknown;
  } finally {
    delete sandboxGlobals.__echoCheckRunRender;
  }
}

function inspectWidgetFiles(files: Readonly<Record<string, string>>) {
  const errors: Array<string> = [];
  const warnings: Array<string> = [];

  const fileNames = Object.keys(files);
  if (fileNames.length > WIDGET_LIMITS.maxImportFiles) {
    errors.push(`Too many files (${fileNames.length} > ${WIDGET_LIMITS.maxImportFiles})`);
  }

  let totalBytes = 0;
  for (const [name, content] of Object.entries(files)) {
    if (
      name
        .split("/")
        .some((part) => !part || /[. ]$/u.test(part) || part.toLowerCase() === ".git") ||
      name.includes(":") ||
      name === "__proto__" ||
      name.includes("\\") ||
      name.includes("\0")
    ) {
      errors.push(`Disallowed file path: ${name}`);
    }
    totalBytes += Buffer.byteLength(content, "utf8");
  }
  if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
    errors.push(`Widget bundle exceeds ${WIDGET_LIMITS.maxImportBytes} bytes`);
  }

  const manifestRaw = files["widget.json"];
  if (manifestRaw === undefined) {
    errors.push("Missing required file: widget.json");
  }
  const entryFile = ENTRY_CANDIDATES.find((candidate) =>
    Object.prototype.hasOwnProperty.call(files, candidate),
  );
  if (entryFile === undefined) {
    errors.push("Missing required entrypoint: index.ts or widget.tsx");
  }

  let manifest: WidgetManifest | null = null;
  if (manifestRaw !== undefined) {
    const validated = validateWidgetManifestJson(manifestRaw);
    manifest = validated.manifest;
    errors.push(...validated.errors);
    if (manifest !== null) {
      if ((manifest.capabilities.exec?.length ?? 0) > 0) {
        warnings.push("Requests exec capability (high risk; requires terminal:operate approval).");
      }
      if ((manifest.capabilities.http?.length ?? 0) > 0) {
        warnings.push(
          "Requests outbound HTTP capability (requires approval bound to code digest).",
        );
      }
      if ((manifest.capabilities.mcp?.length ?? 0) > 0) {
        warnings.push(
          "Requests MCP tool capability (shown as may change things; requires approval).",
        );
      }
    }
  }

  for (const [name, source] of Object.entries(files)) {
    if (!/\.(?:ts|tsx|js|mjs)$/u.test(name)) continue;
    if (/\b(?:require|eval|Function)\s*\(/u.test(source)) {
      errors.push(`Disallowed dynamic code primitive (require/eval/Function) in ${name}.`);
    }
    if (
      /\bfrom\s+["'](?:node:[^"']+|fs|path|child_process|net|http|https|os|process)["']/u.test(
        source,
      )
    ) {
      errors.push(`Widgets have no ambient Node/OS imports (${name}); use ctx capabilities only.`);
    }
  }

  return { errors, warnings, manifest, entryFile };
}

export function checkWidgetFilesStatic(
  files: Readonly<Record<string, string>>,
  options?: CheckWidgetOptions,
): WidgetCheckResult {
  const { errors, warnings, manifest, entryFile } = inspectWidgetFiles(files);
  const sizesChecked: Array<WidgetSize> = [];
  if (errors.length === 0 && entryFile !== undefined) {
    try {
      const { bundledScript } = bundleWidgetFilesForVm(files);
      const { sandboxGlobals, context, controller } = createDryRunVmContext();
      const script = new NodeVM.Script(bundledScript, { filename: `${entryFile}.bundle.js` });
      const widgetDef = script.runInContext(context, { timeout: WIDGET_LIMITS.readCpuMs });
      const regError = controller.registerWidgetDef(widgetDef);

      if (regError) {
        errors.push(regError);
      } else {
        const targetSizes = options?.sizes ?? manifest?.sizes ?? ALL_WIDGET_SIZES;
        const sampleData =
          options?.sampleData === undefined ? defaultDryRunSampleData() : options.sampleData;
        const config = options?.config ?? {};
        for (const size of targetSizes) {
          try {
            const tree = runRenderDryRun(
              controller,
              sandboxGlobals,
              context,
              sampleData,
              size,
              config,
            );
            const treeErrors = validateWidgetTree(tree);
            if (treeErrors.length > 0) {
              for (const treeError of treeErrors) {
                errors.push(`Size "${size}": ${treeError}`);
              }
            } else {
              sizesChecked.push(size);
            }
          } catch (renderErr) {
            const msg = renderErr instanceof Error ? renderErr.message : String(renderErr);
            errors.push(`Size "${size}": ${msg}`);
          }
        }
      }
    } catch (compileErr) {
      const msg = compileErr instanceof Error ? compileErr.message : String(compileErr);
      if (!errors.some((e) => e.includes(msg))) {
        errors.push(msg);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    sizesChecked,
  };
}

/**
 * Full async check: validates manifest & static rules, strips TS, bundles local helpers,
 * executes `read()` against an empty read-only mock context, and dry-runs `render()` across
 * declared sizes (or `["s", "l", "xl"]`) validating every returned `WidgetUiNode`.
 */
export async function checkWidgetFiles(
  files: Readonly<Record<string, string>>,
  options?: CheckWidgetOptions,
): Promise<WidgetCheckResult> {
  if (options?.sampleData !== undefined) {
    return checkWidgetFilesStatic(files, options);
  }

  const { errors, warnings, manifest, entryFile } = inspectWidgetFiles(files);
  const sizesChecked: Array<WidgetSize> = [];
  if (errors.length > 0 || !manifest || !entryFile) {
    return { ok: false, errors, warnings, sizesChecked };
  }

  const readTimeoutMs = Math.max(10, options?.readTimeoutMs ?? WIDGET_LIMITS.readWallMs);
  const config = options?.config ?? {};
  let script: NodeVM.Script;
  try {
    const { bundledScript } = bundleWidgetFilesForVm(files);
    script = new NodeVM.Script(bundledScript, { filename: `${entryFile}.bundle.js` });
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    return { ok: false, errors, warnings, sizesChecked };
  }

  // Match a live refresh: each size gets its own VM and renders the data read for that size.
  for (const size of options?.sizes ?? manifest.sizes) {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const read = Promise.withResolvers<string>();
      const { sandboxGlobals, context, controller } = createDryRunVmContext((errStr, dataJson) => {
        if (errStr) read.reject(new Error(`Widget read() failed: ${errStr}`));
        else read.resolve(dataJson);
      });
      const widgetDef = script.runInContext(context, { timeout: WIDGET_LIMITS.readCpuMs });
      const regError = controller.registerWidgetDef(widgetDef);
      if (regError) throw new Error(regError);

      controller.prepareRead(
        JSON.stringify({
          now: "2026-01-01T00:00:00.000Z",
          size,
          config,
          capabilities: manifest.capabilities,
        }),
      );
      Object.defineProperty(sandboxGlobals, "__echoCheckRunRead", {
        value: controller.invokeRead,
        configurable: true,
        writable: false,
        enumerable: false,
      });
      NodeVM.runInContext("__echoCheckRunRead()", context, {
        filename: `${entryFile}.read.js`,
        timeout: Math.min(readTimeoutMs, WIDGET_LIMITS.readCpuMs),
      });
      // oxlint-disable-next-line effecttsgo/global-timers -- plain Promise timeout guard outside Effect runtime.
      timeoutHandle = setTimeout(() => {
        read.reject(new Error(`Widget read() exceeded the ${readTimeoutMs}ms timeout.`));
      }, readTimeoutMs);
      const dataJson = await read.promise;
      if (Buffer.byteLength(dataJson, "utf8") > WIDGET_LIMITS.dataBytes) {
        throw new Error(`Widget read() data exceeds ${WIDGET_LIMITS.dataBytes} bytes.`);
      }
      const tree = runRenderDryRun(
        controller,
        sandboxGlobals,
        context,
        JSON.parse(dataJson),
        size,
        config,
      );
      const treeErrors = validateWidgetTree(tree);
      if (treeErrors.length === 0) sizesChecked.push(size);
      for (const error of treeErrors) errors.push(`Size "${size}": ${error}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`Size "${size}": ${message}`);
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
  return { ok: errors.length === 0, errors, warnings, sizesChecked };
}

function readWidgetDirectoryFiles(dirPath: string): {
  readonly files: Record<string, string> | null;
  readonly error: string | null;
} {
  if (!NodeFS.existsSync(dirPath)) {
    return { files: null, error: `Directory does not exist: ${dirPath}` };
  }
  const files: Record<string, string> = Object.create(null);
  let totalBytes = 0;
  const walk = (current: string) => {
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      if (entry.isSymbolicLink()) {
        throw new Error(`Symlinks are not allowed in widget directories: ${entry.name}`);
      }
      const full = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        if (!entry.isFile()) throw new Error(`Unsupported widget file: ${entry.name}`);
        if (Object.keys(files).length >= WIDGET_LIMITS.maxImportFiles) {
          throw new Error(`Widget bundle exceeds ${WIDGET_LIMITS.maxImportFiles} files`);
        }
        totalBytes += NodeFS.statSync(full).size;
        if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
          throw new Error(`Widget bundle exceeds ${WIDGET_LIMITS.maxImportBytes} bytes`);
        }
        const rel = NodePath.relative(dirPath, full).replace(/\\/gu, "/");
        files[rel] = NodeFS.readFileSync(full, "utf8");
      }
    }
  };
  try {
    walk(dirPath);
    return { files, error: null };
  } catch (error) {
    return { files: null, error: error instanceof Error ? error.message : String(error) };
  }
}

export function checkWidgetDirectory(dirPath: string): WidgetCheckResult {
  const { files, error } = readWidgetDirectoryFiles(dirPath);
  if (!files) {
    return {
      ok: false,
      errors: [error ?? `Unable to read widget directory: ${dirPath}`],
      warnings: [],
      sizesChecked: [],
    };
  }
  return checkWidgetFilesStatic(files);
}

export async function checkWidgetDirectoryAsync(dirPath: string): Promise<WidgetCheckResult> {
  const { files, error } = readWidgetDirectoryFiles(dirPath);
  if (!files) {
    return {
      ok: false,
      errors: [error ?? `Unable to read widget directory: ${dirPath}`],
      warnings: [],
      sizesChecked: [],
    };
  }
  return checkWidgetFiles(files);
}
