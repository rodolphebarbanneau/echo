// Operator-only. The remote Docker engine is reached through the operator's SSH
// configuration. The workspace host never receives the operator's SSH credentials.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

const root = resolve(import.meta.dirname, "..");
const descriptor = "/.well-known/t3/environment";
const run = promisify(execFile);

export function planWorkspace(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      host: { type: "string" },
      name: { type: "string" },
      origin: { type: "string" },
      port: { type: "string", default: "3773" },
      instance: { type: "string" },
      apply: { type: "boolean" },
      verify: { type: "boolean" },
    },
  });
  const { host, port, origin } = values;
  if (!host || !/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][\w.-]*$/u.test(host))
    throw new Error("Specify a trusted SSH destination with --host [user@]alias.");
  if (!/^[1-9]\d{3,4}$/u.test(port) || Number(port) < 1024 || Number(port) > 65535)
    throw new Error("Choose a loopback port between 1024 and 65535.");
  if (!origin || !/^https:\/\/[a-zA-Z\d.:[\]-]+\/?$/u.test(origin) || !URL.canParse(origin))
    throw new Error("Specify an HTTPS origin without a path, query or credentials.");
  const name = values.name?.trim();
  if (!name || name.length > 120 || /\p{C}/u.test(name))
    throw new Error("Provide a workspace name of up to 120 characters.");
  if (values.verify && (values.apply || !values.instance))
    throw new Error("Use --verify with the original --instance and without --apply.");
  const instance = values.instance ?? "echo-" + randomUUID().replaceAll("-", "");
  if (!/^echo-[a-f0-9]{16,32}$/u.test(instance)) throw new Error("Invalid Echo instance name.");
  return {
    host,
    instance,
    volume: instance + "-data",
    origin: new URL(origin).origin,
    port,
    name,
    mode: values.apply ? "apply" : values.verify ? "verify" : "plan",
  };
}

type Plan = ReturnType<typeof planWorkspace>;
type DockerCommand = (args: string[]) => Promise<string>;

function dockerForHost(host: string): DockerCommand {
  return async (args) => {
    const { stdout } = await run("docker", ["--host", "ssh://" + host, ...args], {
      cwd: root,
      timeout: args[0] === "build" ? 30 * 60_000 : 60_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.trim();
  };
}

export async function provision(
  plan: Plan,
  docker: DockerCommand,
  readPublicId: (url: string) => Promise<string>,
) {
  if (plan.mode === "plan") return;
  const { instance, volume, name, port, origin } = plan;
  // Never reuse a container or data volume, even one left behind by a failed install.
  if (plan.mode === "apply") {
    const check = async () => {
      const containers = await docker(["container", "ls", "-a", "--format", "{{.Names}}"]);
      const volumes = await docker(["volume", "ls", "--format", "{{.Name}}"]);
      if (containers.split(/\r?\n/u).includes(instance) || volumes.split(/\r?\n/u).includes(volume))
        throw new Error(
          "Existing container or data volume. Use --verify to check the original installation.",
        );
    };
    await check();
    const dir = await mkdtemp(join(tmpdir(), "echo-build-"));
    try {
      const file = join(dir, "image");
      await docker(["build", "--iidfile", file, "-f", "deploy/docker/Dockerfile", "."]);
      const image = (await readFile(file, "utf8")).trim();
      if (!/^sha256:[a-f0-9]{64}$/u.test(image)) throw new Error("Missing Docker build identity.");
      await check();
      await docker([
        "run",
        "-d",
        "--name",
        instance,
        "--restart",
        "unless-stopped",
        "-p",
        "127.0.0.1:" + port + ":3773",
        "--mount",
        "type=volume,source=" + volume + ",target=/data/echo",
        "-e",
        "ECHO_MASTER_NAME=" + name,
        "-e",
        "ECHO_PUBLIC_URL=" + origin,
        image,
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  const checkHost =
    "fetch('http://127.0.0.1:3773" +
    descriptor +
    "'," +
    "{redirect:'error',signal:AbortSignal.timeout(3000)}).then(r=>r.json()).then(d=>console.log(d.environmentId))";
  let id = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      id = await docker(["exec", instance, "node", "-e", checkHost]);
      if (id && id !== "undefined" && id !== "null") break;
    } catch {
      // The container may still be starting.
    }
    await sleep(1000);
  }
  if (!id || id === "undefined" || id === "null")
    throw new Error("Could not verify the new workspace host.");
  const publicId = await readPublicId(origin + descriptor);
  if (id !== publicId)
    throw new Error(
      "The public HTTPS address reaches a different machine. Check your reverse proxy.",
    );
}

async function main() {
  const plan = planWorkspace(process.argv.slice(2));
  console.log(
    "Workspace host",
    plan.instance,
    "on",
    plan.host,
    "using 127.0.0.1:" + plan.port,
    "at",
    plan.origin,
  );
  if (plan.mode === "plan") {
    console.log("Dry run. Add --apply to build and start a new isolated Docker host over SSH.");
    return;
  }
  await run(
    "ssh",
    [
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ConnectTimeout=10",
      plan.host,
      "docker version --format '{{.Server.Version}}'",
    ],
    { timeout: 20_000, windowsHide: true },
  );
  await provision(plan, dockerForHost(plan.host), async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: "error" });
    if (!response.ok) throw new Error("The public HTTPS endpoint did not respond.");
    return (await response.json()).environmentId;
  });
  console.log("Verified host identity. In a private terminal, generate a one-time link with");
  console.log(
    "docker --host ssh://" +
      plan.host +
      " exec " +
      plan.instance +
      " node /opt/echo/dist/bin.mjs pair --base-dir /data/echo/t3",
  );
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    // Do not echo remote stderr, environment values, build output or pairing links.
    console.error(
      error instanceof Error && !("cmd" in error)
        ? error.message
        : "Check the trusted SSH destination, Docker permissions, build and port availability.",
    );
    console.error(
      "Existing data is preserved. After a container starts, retry with --verify and its --instance in place of --apply.",
    );
    process.exitCode = 1;
  });
}
