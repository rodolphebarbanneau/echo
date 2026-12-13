// Defence in depth for the test child. The primary control is the empty live
// driver graph. CI also runs the entire test tree in a loopback-only namespace.
import child from "node:child_process";
import dns from "node:dns";
import dgram from "node:dgram";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Socket } from "node:net";
import { basename, isAbsolute, relative, resolve } from "node:path";

export function installFixtureGuard(port, report) {
  const block = (counter, label) => {
    const stack = new Error().stack
      ?.split("\n")
      .slice(2, 9)
      .map((frame) => frame.replace(/file:.*?\/t3code\//u, ""))
      .join("\n");
    report(counter, label, stack);
    throw new Error("Offline verification denied " + label);
  };
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof first === "object" ? first.host : args[1];
    const target = typeof first === "object" ? first.port : first;
    if (host !== "127.0.0.1" || Number(target) !== port) {
      const domain = String(host).match(/([a-z0-9-]+\.[a-z]+)$/iu)?.[0] ?? "other";
      block("externalConnections", "a non-fixture socket (" + domain + ")");
    }
    return connect.apply(this, args);
  };
  for (const resolver of [
    dns,
    dns.promises,
    dns.Resolver.prototype,
    dns.promises.Resolver.prototype,
  ]) {
    for (const key of Object.getOwnPropertyNames(resolver)) {
      if (/^(?:resolve|reverse|lookupService)/u.test(key)) {
        resolver[key] = () => block("externalConnections", "a DNS query");
      }
    }
    if (resolver.lookup) {
      const lookup = resolver.lookup;
      resolver.lookup = (name, ...args) => {
        if (name !== "127.0.0.1") block("externalConnections", "a host lookup");
        return lookup.call(resolver, name, ...args);
      };
    }
  }
  dgram.createSocket = () => block("externalConnections", "a datagram socket");
  const home = resolve(process.env.HOME);
  // On Linux the JS realpath walks from /, which would require granting
  // read access to /tmp itself. Resolve the authorized path in one native
  // call, as Effect already does on Windows. Do not mask symlink targets.
  if (process.platform !== "win32") {
    const native = fs.realpath.native;
    fs.realpath = Object.assign((...args) => native(...args), { native });
  }
  const taskkill = process.platform === "win32"
    ? resolve(process.env.SystemRoot, "System32", "taskkill.exe")
    : undefined;
  const liveChildren = new Map();
  // fff-node chooses its native search library by shelling out to ldd. Model
  // that one read from Node's runtime report, without ever starting a shell.
  let libc;
  const local = (file) => {
    const path = relative(home, resolve(file));
    return !isAbsolute(path) && !path.startsWith("..");
  };
  const check = (file, args, opts) => {
    if (
      typeof file === "string" &&
      Array.isArray(args) &&
      !opts?.shell &&
      local(opts?.cwd || process.cwd())
    ) {
      if (
        /^git(?:\.exe)?$/iu.test(file) &&
        (opts?.env ?? process.env).GIT_ALLOW_PROTOCOL === "file"
      )
        return;
      if (
        file === process.execPath &&
        args.length === 3 &&
        args[0] === "--max-old-space-size=32" &&
        args[1] === "--disable-warning=ExperimentalWarning" &&
        /^harness-[a-f0-9]+\.mjs$/u.test(basename(args[2])) &&
        local(args[2])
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
  ]) {
    const original = child[method];
    child[method] = function (file, args, options, ...rest) {
      if (
        process.platform === "linux" &&
        method === "execSync" &&
        file === "ldd --version 2>&1" &&
        args?.encoding === "utf-8"
      ) {
        return (libc ??= process.report.getReport().header.glibcVersionRuntime ? "glibc" : "musl");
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
        return original.call(this, taskkill, args, { windowsHide: true }, ...rest);
      }
      check(file, args, options);
      const handle = original.call(this, file, args, options, ...rest);
      if (taskkill && handle?.pid && method === "spawn") {
        const key = String(handle.pid);
        liveChildren.set(key, handle);
        handle.once("exit", () => {
          if (liveChildren.get(key) === handle) liveChildren.delete(key);
        });
      }
      return handle;
    };
  }
  syncBuiltinESMExports();
  return () => block("realAdapters", "a real provider adapter");
}
