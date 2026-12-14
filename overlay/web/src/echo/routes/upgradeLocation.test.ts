import { describe, expect, it } from "vite-plus/test";
import { upgradeLocation } from "./upgradeLocation";

describe("saved Space links", () => {
  it.each([
    ["/echo/projects/p%2F1/boards/ops?tab=x#card", "/echo/spaces/p%2F1/boards/ops?tab=x#card"],
    ["/echo/projects/p/goals/g", "/echo/spaces/p/goals/g"],
    ["/echo/projects/p/orchestrator", "/echo/spaces/p/orchestrator"],
    ["/echo/orbit/projects/p?board=ops", "/echo/orbit/spaces/p?board=ops"],
    ["/settings/projects?echoProject=p%2B1&tab=rules", "/settings/spaces?tab=rules&spaceId=p%2B1"],
    ["/settings/projects?project=p&machine=local", "/settings/projects?project=p&machine=local"],
    ["/settings/projects?echoProject=old&spaceId=p#details", "/settings/spaces?spaceId=p#details"],
    ["/echo/projects/", "/echo/projects/"],
    ["/echo/projects-old/foo", "/echo/projects-old/foo"],
    ["/echo/spaces/id", "/echo/spaces/id"],
  ])("converts %s once in both history modes", (from, to) => {
    for (const [prefix, hash] of [
      ["https://server", false],
      ["file:///app/index.html?theme=dark#", true],
    ] as const) {
      const result = upgradeLocation(prefix + from, hash);
      expect(result).toBe(prefix + to);
      expect(upgradeLocation(result, hash)).toBe(result);
    }
  });
});
