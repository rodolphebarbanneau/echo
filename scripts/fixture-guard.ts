// Defence in depth for the test child. The primary control is the empty live
// driver graph. CI also runs the entire test tree in a loopback-only namespace.
import child from "node:child_process";
import dns from "node:dns";
import dgram from "node:dgram";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Socket } from "node:net";
import { basename, isAbsolute, relative, resolve } from "node:path";

type Denial = "externalConnections" | "providerProcesses" | "realAdapters";

export function installFixtureGuard(
  port: number,
  report: (counter: Denial, label: string, stack: string | undefined) => void,
) {
  const block = (counter: Denial, label: string): never => {
    const stack = new Error().stack
      ?.split("\n")
      .slice(2, 9)
      .map((frame) => frame.replace(/file:.*?\/t3code\//u, ""))
      .join("\n");
    report(counter, label, stack);
    throw new Error("Offline verification denied " + label);
  };
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = first && typeof first === "object" && "host" in first ? first.host : args[1];
    const target = first && typeof first === "object" && "port" in first ? first.port : first;
    if (host !== "127.0.0.1" || Number(target) !== port) {
      const domain = String(host).match(/([a-z0-9-]+\.[a-z]+)$/iu)?.[0] ?? "other";
      block("externalConnections", "a non-fixture socket (" + domain + ")");
    }
    return Reflect.apply(connect, this, args);
  };
  for (const resolver of [
    dns,
    dns.promises,
    dns.Resolver.prototype,
    dns.promises.Resolver.prototype,
  ]) {
    for (const key of Object.getOwnPropertyNames(resolver)) {
      if (/^(?:resolve|reverse|lookupService)/u.test(key)) {
        Object.defineProperty(resolver, key, {
          value: () => block("externalConnections", "a DNS query"),
        });
      }
    }
    if ("lookup" in resolver) {
      const lookup = resolver.lookup;
      Object.defineProperty(resolver, "lookup", {
        value: (name: string, ...args: unknown[]) => {
          if (name !== "127.0.0.1") block("externalConnections", "a host lookup");
          return Reflect.apply(lookup, resolver, [name, ...args]);
        },
      });
    }
  }
  dgram.createSocket = () => block("externalConnections", "a datagram socket");
  if (!process.env.HOME) throw new Error("Missing fixture home.");
  const home = resolve(process.env.HOME);
  // On Linux the JS realpath walks from /, which would require granting
  // read access to /tmp itself. Resolve the authorized path in one native
  // call, as Effect already does on Windows. Do not mask symlink targets.
  if (process.platform !== "win32") {
    const native = fs.realpath.native;
    Object.defineProperty(fs, "realpath", {
      value: Object.assign((...args: unknown[]) => Reflect.apply(native, fs, args), { native }),
    });
  }
  const taskkill =
    process.platform === "win32" && process.env.SystemRoot
      ? resolve(process.env.SystemRoot, "System32", "taskkill.exe")
      : undefined;
  const liveChildren = new Map<string, child.ChildProcess>();
  // fff-node chooses its native search library by shelling out to ldd. Model
  // that one read from Node's runtime report, without ever starting a shell.
  let libc: "glibc" | "musl" | undefined;
  const local = (file: string) => {
    const path = relative(home, resolve(file));
    return !isAbsolute(path) && !path.startsWith("..");
  };
  const check = (file: unknown, args: unknown, opts: child.SpawnOptions | undefined) => {
    if (
      typeof file === "string" &&
      Array.isArray(args) &&
      !opts?.shell &&
      typeof opts?.cwd !== "object" &&
      local(opts?.cwd || process.cwd())
    ) {
      if (
        /^git(?:\.exe)?$/iu.test(file) &&
        ["file", ""].includes((opts?.env ?? process.env).GIT_ALLOW_PROTOCOL ?? "denied")
      )
        return;
      if (
        file === process.execPath &&
        args.length === 6 &&
        args[0] === "--permission" &&
        args[1] === "--disallow-code-generation-from-strings" &&
        args[2] === "--no-addons" &&
        args[3] === "--max-old-space-size=32" &&
        args[4] === "--disable-warning=ExperimentalWarning" &&
        /^harness-[a-f0-9]+\.mjs$/u.test(basename(args[5])) &&
        local(args[5])
      )
        return;
    }
    block("providerProcesses", "an unapproved child process (" + basename(String(file)) + ")");
  };
  for (const method of [
    "spawn",
    "spawnSync",
    "execFile",
    "execFileSync",
    "exec",
    "execSync",
    "fork",
  ] as const) {
    const original = child[method];
    function guarded(
      this: unknown,
      file: string,
      args: unknown,
      options?: child.SpawnOptions,
      ...rest: unknown[]
    ) {
      if (
        process.platform === "linux" &&
        method === "execSync" &&
        file === "ldd --version 2>&1" &&
        args &&
        typeof args === "object" &&
        "encoding" in args &&
        args.encoding === "utf-8"
      ) {
        const { header } = process.report.getReport() as {
          header: { glibcVersionRuntime?: string };
        };
        return (libc ??= header.glibcVersionRuntime ? "glibc" : "musl");
      }
      // Effect cancels Windows process groups with taskkill. Only the exact
      // cleanup of a still-running child this guard approved is permitted.
      if (
        taskkill &&
        method === "execFile" &&
        file === "taskkill" &&
        Array.isArray(args) &&
        args.length === 4 &&
        args[0] === "/pid" &&
        args[2] === "/T" &&
        args[3] === "/F" &&
        !options?.shell &&
        liveChildren.has(args[1])
      ) {
        return Reflect.apply(original, this, [taskkill, args, { windowsHide: true }, ...rest]);
      }
      check(file, args, options);
      const handle: unknown = Reflect.apply(original, this, [file, args, options, ...rest]);
      if (taskkill && handle instanceof child.ChildProcess && handle.pid && method === "spawn") {
        const key = String(handle.pid);
        liveChildren.set(key, handle);
        handle.once("exit", () => {
          if (liveChildren.get(key) === handle) liveChildren.delete(key);
        });
      }
      return handle;
    }
    Object.defineProperty(child, method, { value: guarded });
  }
  syncBuiltinESMExports();
  return () => block("realAdapters", "a real provider adapter");
}
