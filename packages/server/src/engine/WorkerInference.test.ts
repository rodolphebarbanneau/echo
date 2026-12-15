import type { SpaceId } from "@echo/contracts";
import { describe, it, expect, vi } from "vite-plus/test";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { redactCredentials } from "../redaction.ts";
import { analyzeEvidence } from "./WorkerAnalysis.ts";
import { classifyExcerpts, OUTPUT_TOKENS } from "./WorkerClassifier.ts";
import { AnalysisBudgetExceeded, PROFILE_NAME, workerInference } from "./WorkerInference.ts";

const spaceId = "test" as SpaceId;
const profile = {
  provider: "openai" as const,
  model: "fixture",
  apiKey: "dedicated-test-key",
  spaces: { test: 1 },
  dailyRequests: 2,
};
const job = {
  kind: "analysis" as const,
  space_id: spaceId,
  attempts: 1,
  generation: 1,
  owner_revision: 1,
  source_id: "synthetic",
};
const signal = AbortSignal.timeout(60000);
function response(labels: unknown) {
  return Response.json({
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify({ labels }) }],
      },
    ],
  });
}

describe("Restricted report inference", () => {
  it.each(["openai", "anthropic"] as const)(
    "pins the %s request to one stateless endpoint, without tools",
    async (provider) => {
      const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(url).toBe(
          provider === "openai"
            ? "https://api.openai.com/v1/responses"
            : "https://api.anthropic.com/v1/messages",
        );
        expect(init).toMatchObject({ redirect: "error", credentials: "omit", signal });
        const data = JSON.parse(String(init?.body));
        expect(data.model).toBe("fixture");
        expect(JSON.stringify(data)).not.toContain(profile.apiKey);
        if (provider === "openai") {
          expect(data).toMatchObject({
            store: false,
            tools: [],
            tool_choice: "none",
            max_output_tokens: OUTPUT_TOKENS,
            text: { format: { strict: true } },
          });
          return response(["decision"]);
        }
        expect(data.tools).toBeUndefined();
        expect(data.messages).toHaveLength(1);
        expect(data.output_config.format.type).toBe("json_schema");
        return Response.json({
          role: "assistant",
          stop_reason: "end_turn",
          content: [{ type: "text", text: '{"labels":["decision"]}' }],
        });
      });
      await expect(
        classifyExcerpts({ ...profile, provider }, ["Waiting for you"], signal, send),
      ).resolves.toEqual(["decision"]);
      expect(send).toHaveBeenCalledOnce();
    },
  );
  it("rejects extra fields, tool calls, too many claims, refusals, malformed, incomplete or oversized responses", async () => {
    for (const value of [
      response(["do_work"]),
      response([]),
      response(["task", "task"]),
      Response.json({ status: "incomplete", output: [] }),
      Response.json({
        status: "completed",
        output: [
          { type: "function_call" },
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: '{"labels":["decision"]}' }],
          },
        ],
      }),
      Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: '{"labels":["decision"],"tool":"continue"}' }],
          },
        ],
      }),
      new Response("x".repeat(65537)),
      new Response("private response", { status: 429 }),
    ]) {
      await expect(
        classifyExcerpts(profile, ["Is this ready?"], signal, async () => value),
      ).rejects.toThrow("analysis_unavailable");
    }
  });
  it("cancels the transport, with no second request or provider fallback", async () => {
    const controller = new AbortController();
    const send = vi.fn(async (_: string | URL | Request, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      controller.abort();
      return response(["task"]);
    });
    await expect(
      classifyExcerpts(profile, ["Something else?"], controller.signal, send),
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
  it("keeps local offsets at the original occurrence and limits optional disclosure to eligible excerpts", async () => {
    const quote = "Maybe a different color?";
    const evidence = [
      "> " + quote,
      "~~~",
      quote,
      "~~~",
      "- **Maybe** a different color?",
      "email the owner at foo@example.org",
      "Add release checks.",
    ].join("\n");
    const infer = vi.fn(async () => ({ labels: ["decision" as const], version: "labels-1/test" }));
    const result = await analyzeEvidence(
      { spaceId, evidence, signal, sourceRevision: 7 },
      undefined,
      infer,
    );
    expect(infer).toHaveBeenCalledWith([quote], signal);
    expect(result.items).toMatchObject([
      {
        kind: "review",
        suggestedKind: "decision",
        text: quote,
        offset: evidence.indexOf("**Maybe"),
      },
      { kind: "task" },
    ]);
    expect(result.coverage.sourceRevision).toBe(7);
    expect(result.coverage.submitted).toHaveLength(1);
    const { start, end } = result.coverage.submitted[0]!;
    expect(redactCredentials(evidence).slice(start, end)).toBe("**Maybe** a different color?");
  });
  it.each([
    "Authorization: Bearer abcsecret987",
    'password = "abcsecret987 token"',
    "-----BEGIN PRIVATE KEY-----\nabcsecret987\n-----END PRIVATE KEY-----",
    "The access token is abcsecret987.",
    "credentials: abcsecret987",
    "My MFA code is abcsecret987.",
    "Current password is:\nabcsecret987",
    "OTP: abcsecret987",
  ])("excludes whole sensitive replies and masks disclosed values", async (secret) => {
    const evidence = "Review the states.\n" + secret + "\nMaybe a different color?";
    const infer = vi.fn(async () => null);
    const result = await analyzeEvidence({ spaceId, evidence, signal }, undefined, infer);
    expect(infer).not.toHaveBeenCalled();
    expect(redactCredentials(evidence)).not.toContain("abcsecret987");
    expect(JSON.stringify(result)).not.toContain("abcsecret987");
  });
  it("keeps skipped decision evidence visibly incomplete", async () => {
    const result = await analyzeEvidence({
      spaceId,
      evidence: "Which callback should I use, https://prod or https://sandbox?",
      signal,
    });
    expect(result.incomplete).toBe(true);
    expect(result.coverage.covered).toHaveLength(0);
    expect(result.coverage.omitted).toHaveLength(1);
  });
  it("makes omitted long lines and clipped excerpts explicit without classifying partial statements", async () => {
    const evidence = "Update settings.\nShould we publish " + "x".repeat(34000);
    const result = await analyzeEvidence({ spaceId, evidence, signal });
    expect(result.incomplete).toBe(true);
    expect(result.coverage.omitted.at(-1)?.end).toBe(evidence.length);
    expect(result.items.map((i) => i.kind)).toEqual(["task"]);
  });
  it("uses only the dedicated profile and rechecks authorization after loading it", async () => {
    const send = vi.fn(async () => response(["information"]));
    const db = new OrchestrationDatabase(":memory:");
    const store = new OrchestrationStore(db, new ChangeFeed());
    const run = (value: unknown, current = true, scope = spaceId) =>
      workerInference(
        {
          getSecret: async (key) => {
            expect(key).toBe(PROFILE_NAME);
            return value ? JSON.stringify(value) : null;
          },
        },
        store,
        { ...job, space_id: scope },
        () => current,
        send,
      )(["Open question."], signal);
    try {
      await expect(run(null)).resolves.toBeNull();
      await expect(run({ ...profile, spaces: {} })).resolves.toBeNull();
      await expect(run({ ...profile, spaces: [] })).resolves.toBeNull();
      await expect(run({ ...profile, provider: "other" })).rejects.toThrow();
      await expect(run({ ...profile, url: "https://other.invalid" })).rejects.toThrow();
      await expect(run({ ...profile, dailyRequests: 0 })).rejects.toThrow();
      await expect(run({ ...profile, dailyRequests: -1 })).rejects.toThrow();
      await expect(run({ ...profile, dailyRequests: 1.5 })).rejects.toThrow();
      await expect(
        run({ ...profile, dailyRequests: Number.MAX_SAFE_INTEGER + 1 }),
      ).rejects.toThrow();
      await expect(run({ ...profile, spaces: { test: 0 } })).rejects.toThrow();
      await expect(run({ ...profile, spaces: [""] })).rejects.toThrow();
      await expect(run(profile, false)).rejects.toThrow();
      expect(send).not.toHaveBeenCalled();

      // Budgets are off by default when omitted or null, while Space authorization still applies.
      const unlimitedArray = {
        provider: profile.provider,
        model: profile.model,
        apiKey: profile.apiKey,
        spaces: ["test"],
      };
      await expect(run(unlimitedArray, true, "other" as SpaceId)).resolves.toBeNull();
      await run(unlimitedArray);
      await run(unlimitedArray);
      const unlimitedMap = {
        provider: profile.provider,
        model: profile.model,
        apiKey: profile.apiKey,
        dailyRequests: null,
        spaces: { test: null },
      };
      await run(unlimitedMap);
      // Arbitrary large positive safe integer caps (> 1000) are valid.
      await run({
        ...profile,
        dailyRequests: Number.MAX_SAFE_INTEGER,
        spaces: { test: 50_000 },
      });
      expect(send).toHaveBeenCalledTimes(4);

      // Clear usage to verify explicit opt-in daily budgets still enforce accurately.
      db.db.exec("DELETE FROM worker_analysis_usage");
      const policy = { ...profile, spaces: { test: 1, other: 4 } };
      await run(policy);
      await expect(run(policy)).rejects.toBeInstanceOf(AnalysisBudgetExceeded);
      await run(policy, true, "other" as SpaceId);
      await expect(run(policy, true, "other" as SpaceId)).rejects.toBeInstanceOf(
        AnalysisBudgetExceeded,
      );
      expect(send).toHaveBeenCalledTimes(6);
      expect(db.db.prepare("SELECT sum(requests) n FROM worker_analysis_usage").get()?.n).toBe(2);
    } finally {
      db.close();
    }
  });
});
