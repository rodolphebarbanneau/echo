import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  UsageLimitSourceId,
  type ServerProvider,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { describe, expect, it } from "vite-plus/test";
import { buildUsageLimits } from "./UsageAndLimitsWidget.logic";

const checkedAt = "2026-09-03T12:00:00.000Z";
const now = Date.parse(checkedAt);
const session = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;
const weekly = { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 0 } as const;
const codex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", email: "one@example.com" },
  checkedAt,
  usageLimits: { checkedAt, windows: [session, weekly] },
  models: [],
  slashCommands: [],
  skills: [],
};

function presentations(
  providers: ServerProvider[],
  usageLimitSources: UsageLimitSourceSnapshots = [],
): LimitPresentations {
  return new Map([
    [
      EnvironmentId.make("desktop"),
      { entry: { target: { label: "Desktop" } }, serverConfig: { providers, usageLimitSources } },
    ],
  ]);
}

describe("Usage & limits", () => {
  it("uses the freshest reading for a shared account and leaves unknown resets blank", () => {
    const input = presentations(
      [codex],
      [
        {
          id: UsageLimitSourceId.make("hub"),
          kind: "cliproxy",
          label: "Hub",
          checkedAt,
          accounts: [
            {
              id: "one",
              driver: codex.driver,
              email: "ONE@example.com",
              usageLimits: {
                checkedAt: "2026-09-03T11:00:00.000Z",
                windows: [{ ...session, usedPercent: 90 }],
              },
            },
          ],
        },
      ],
    );
    expect(buildUsageLimits(input, now)).toMatchObject({
      hasNotices: false,
      groups: [
        {
          driver: "codex",
          label: null,
          accountCount: 1,
          windows: [
            { remainingPercent: 60, reset: formatResetsIn(session, now) },
            { remainingPercent: 100, reset: null },
          ],
        },
      ],
    });
    expect(buildUsageLimits(input, now, new Set(["codex"]))).toEqual({
      groups: [],
      hasNotices: false,
    });
  });

  it("weights capacity by plan and delays a blocked session until its weekly reset", () => {
    const input = presentations([
      {
        ...codex,
        auth: { ...codex.auth, label: "ChatGPT Pro 200 Subscription" },
        usageLimits: {
          checkedAt,
          windows: [session, { ...weekly, usedPercent: 100, resetsAt: "2026-09-03T15:00:00.000Z" }],
        },
      },
      {
        ...codex,
        instanceId: ProviderInstanceId.make("plus"),
        auth: {
          status: "authenticated",
          email: "two@example.com",
          label: "ChatGPT Plus Subscription",
        },
        usageLimits: {
          checkedAt,
          windows: [{ ...session, usedPercent: 0, resetsAt: undefined }, weekly],
        },
      },
    ]);
    // The blocked Pro account holds 20 of the 21 available capacity units.
    expect(buildUsageLimits(input, now).groups).toMatchObject([
      {
        accountCount: 2,
        windows: [
          { remainingPercent: 5, reset: "+95% in 3h 0m" },
          { remainingPercent: 5, reset: "+95% in 3h 0m" },
        ],
      },
    ]);
  });

  it("distinguishes no providers from a failed probe without inventing a quota", () => {
    expect(buildUsageLimits(presentations([]), now)).toEqual({ groups: [], hasNotices: false });
    const failed = presentations([
      {
        ...codex,
        usageLimits: { checkedAt, windows: [], unavailable: { reason: "probeFailed" } },
      },
    ]);
    expect(buildUsageLimits(failed, now)).toEqual({ groups: [], hasNotices: true });
  });

  it("keeps a custom HTTP quota visible when a provider is hidden", () => {
    const input = presentations(
      [codex],
      [
        {
          id: UsageLimitSourceId.make("gateway"),
          kind: "http",
          label: "Gateway",
          checkedAt,
          accounts: [],
          quotaAccounts: [{ id: "team", label: "Team", windows: [session] }],
        },
      ],
    );
    const result = buildUsageLimits(input, now, new Set(["codex"]));
    expect(result.groups).toMatchObject([
      {
        driver: null,
        label: expect.stringMatching(/Gateway.*Team/),
        accountCount: 1,
        windows: [{ remainingPercent: 60, reset: formatResetsIn(session, now) }],
      },
    ]);
    expect(result.hasNotices).toBe(false);
  });
});
