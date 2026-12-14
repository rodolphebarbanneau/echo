import { strict as assert } from "node:assert";
import { test } from "node:test";
import { writeFile } from "node:fs/promises";
import { planWorkspace, provision } from "./provision-workspace.ts";

const args = [
  "--host",
  "dev@server",
  "--name",
  "Acme 'production' & QA",
  "--origin",
  "https://acme.example.com/",
  "--instance",
  "echo-1234567890abcdef",
];
const apply = planWorkspace([...args, "--apply"]);

test("SSH provisioning is opt-in and rejects malformed destinations, ports and names", async () => {
  const forbid = async () => assert.fail("A plan should have no external effects");
  await provision(planWorkspace(args), forbid, forbid);
  for (const [option, value] of [
    ["--host", "-x"],
    ["--host", "ssh://dev@host"],
    ["--host", "server; exit"],
    ["--origin", "http://example.org"],
    ["--origin", "https://user:pass@example.org"],
    ["--origin", "https://example.org/?token=test"],
    ["--origin", "https://example.org/echo"],
    ["--instance", "existing"],
    ["--name", "a\nb"],
    ["--name", ""],
  ] as const) {
    const input = args.slice();
    input[input.indexOf(option) + 1] = value;
    assert.throws(() => planWorkspace(input));
  }
  for (const port of ["99", "06666", "65536"])
    assert.throws(() => planWorkspace([...args, "--port", port]));
  assert.throws(() => planWorkspace([...args, "--apply", "--verify"]));
});

test("SSH setup stops before touching existing containers or detached volumes", async () => {
  for (const existing of ["container", "volume"]) {
    await assert.rejects(
      provision(
        apply,
        async ([kind, op]) => {
          assert.equal(op, "ls");
          if (kind !== existing) return "";
          return existing === "container" ? apply.instance : apply.volume;
        },
        assert.fail,
      ),
      /Existing container/,
    );
  }
});

test("SSH setup passes arguments independently, binds loopback and confirms remote identity", async () => {
  const commands: string[] = [];
  const image = "sha256:" + "1".repeat(64);
  await provision(
    apply,
    async (command) => {
      const [operation, flag, output] = command;
      assert(operation);
      commands.push(operation);
      if (operation === "build") {
        assert.equal(flag, "--iidfile");
        assert(output);
        await writeFile(output, image);
      }
      if (operation === "run") {
        assert.ok(command.includes("127.0.0.1:3773:3773"));
        assert.ok(command.includes("ECHO_MASTER_NAME=" + apply.name));
        assert.ok(command.includes("type=volume,source=" + apply.volume + ",target=/data/echo"));
        assert.equal(command.at(-1), image);
      }
      return operation === "exec" ? "machine-1" : "";
    },
    async (url) => {
      assert.equal(url, "https://acme.example.com/.well-known/t3/environment");
      return "machine-1";
    },
  );
  assert.deepEqual(commands, [
    "container",
    "volume",
    "build",
    "container",
    "volume",
    "run",
    "exec",
  ]);
});

test("a retry can verify an existing deployment and refuses a different machine", async () => {
  const plan = planWorkspace([...args, "--verify"]);
  await assert.rejects(
    provision(
      plan,
      async (command) => {
        assert.equal(command[0], "exec");
        return "machine-1";
      },
      async () => "machine-2",
    ),
    /different machine/,
  );
});
