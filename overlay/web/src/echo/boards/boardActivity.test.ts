import { emptyEchoState } from "@echo/client/sync";
import type {
  BuiltinWidgetSlug,
  EffectId,
  EffectRecord,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  SpaceId,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { getBuiltinWidgetHeaderCount, selectScopedMergedEffects } from "./boardActivity";
import { supportsWidgetScope } from "./widgetCatalog";

describe("board scope", () => {
  it("distinguishes environment and project IDs containing colons when counting landed work", () => {
    const createdAt = "2026-03-01T00:00:00.000Z" as IsoDateTime;
    const spaceId = "alpha" as SpaceId;
    const merged: EffectRecord = {
      id: "merged" as EffectId,
      actionId: null,
      wakeId: null,
      effectClass: "land",
      kind: "merge_pr",
      payload: {
        kind: "merge_pr",
        environmentId: "a" as EnvironmentId,
        projectId: "b:c" as ProjectId,
        pullRequestNumber: 7,
        targetBranch: "main",
        expectedHeadSha: "abc",
        method: "squash",
      },
      payloadDigest: "",
      gateVerdict: "allow",
      gateReason: "",
      status: "done",
      t3CommandId: "test",
      attempts: 1,
      createdAt,
      finishedAt: null,
    };
    const state = {
      ...emptyEchoState(),
      members: [
        {
          spaceId,
          project: { environmentId: "a:b" as EnvironmentId, projectId: "c" as ProjectId },
          addedAt: createdAt,
        },
      ],
      effects: new Map([[merged.id, merged]]),
    };
    expect(selectScopedMergedEffects(state, null)).toEqual([merged]);
    expect(selectScopedMergedEffects(state, spaceId)).toEqual([]);
    expect(getBuiltinWidgetHeaderCount("landed", state, spaceId, []).count).toBeNull();
    const matching = {
      ...state,
      members: [
        {
          spaceId,
          project: { environmentId: "a" as EnvironmentId, projectId: "b:c" as ProjectId },
          addedAt: createdAt,
        },
      ],
    };
    expect(getBuiltinWidgetHeaderCount("landed", matching, spaceId, []).count).toBe(1);
  });

  it("allows manual placement independently of the default board templates", () => {
    const availability = (slug: BuiltinWidgetSlug) => {
      const widget = { kind: "builtin" as const, slug };
      return [supportsWidgetScope(widget, "root"), supportsWidgetScope(widget, "space")];
    };
    expect(availability("where_it_works")).toEqual([true, true]);
    expect(availability("goals")).toEqual([false, true]);
    expect(availability("usage_and_limits")).toEqual([true, false]);
    expect(availability("brief")).toEqual([true, true]);
  });
});
