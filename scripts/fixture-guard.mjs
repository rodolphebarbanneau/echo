// Defence in depth for the test child. The primary control is the empty live
// driver graph. CI also runs the entire test tree in a loopback-only namespace.
import child from "node:child_process";
import dns from "node:dns";
import dgram from "node:dgram";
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
      check(file, args, options);
      return original.call(this, file, args, options, ...rest);
    };
  }
  syncBuiltinESMExports();
  return () => block("realAdapters", "a real provider adapter");
}
