import { describe, expect, it } from "vite-plus/test";
import { workspacePreloads } from "./echoRoutePreload.logic";

describe("workspace preloading", () => {
  it.each([
    ["/echo", ["board"]],
    ["/echo/spaces/one/boards/plan", ["board"]],
    ["/echo/actions/one", ["action", "markdown"]],
    ["/echo/spaces/one/goals/goal", ["goal"]],
    ["/echo/orbit/actions/one", ["orbit"]],
    ["/echo/spaces/one/orchestrator", ["orchestrator", "chat"]],
    ["/env/thread", ["thread"]],
    ["/draft/new/", ["thread"]],
    ["/settings/threads", []],
    ["/echo/widgets", []],
    ["/pair/token", []],
  ] as const)("warms only the view needed by %s", (pathname, expected) => {
    expect(workspacePreloads(pathname)).toEqual(expected);
  });
});
