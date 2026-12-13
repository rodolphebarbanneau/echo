import { WORKER_REPORT_JSON_SCHEMA } from "@echo/contracts";
import { OrchestrationV2ThreadLaunchInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { checkOutput, outputRequestProblem } from "../orchestration-v2/runOutput.ts";

const decodeLaunch = Schema.decodeSync(OrchestrationV2ThreadLaunchInput);

it("keeps the schema across the native launch decoder and validates report references on submission", async () => {
  const launch = decodeLaunch({
    commandId: "cmd-report",
    projectId: "proj-echo",
    title: "Test a worker",
    modelSelection: { instanceId: "codex", model: "fixture" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
    initialMessage: {
      text: "Verify the project",
      attachments: [],
      outputSchema: WORKER_REPORT_JSON_SCHEMA,
    },
  });
  const schema = launch.initialMessage!.outputSchema!;
  expect(schema).toEqual(WORKER_REPORT_JSON_SCHEMA);
  expect(outputRequestProblem(schema, launch.initialMessage!)).toBeNull();
  const report = {
    version: 1,
    outcome: "completed",
    summary: "Tests passed.",
    changes: [],
    verification: [{ text: "Passed", evidenceKeys: ["unit"] }],
    evidence: [{ key: "unit", description: "Unit suite" }],
    decisions: [],
    blockers: [],
    nextSteps: [],
  };
  const submit = (value: unknown) => Effect.runPromise(checkOutput(schema, JSON.stringify(value)));
  expect(await submit(report)).toEqual(Result.succeed(report));
  expect(Result.isFailure(await submit({ ...report, evidence: [] }))).toBe(true);
  expect(Result.isFailure(await submit({ ...report, threadId: "spoof" }))).toBe(true);
  expect(Result.isSuccess(await Effect.runPromise(checkOutput({ type: "object" }, "{}")))).toBe(
    true,
  );
});
