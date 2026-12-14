import { EnvironmentId, ProjectId, SpaceId, ThreadId } from "@echo/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { readThreadRouteScope } from "../sidebar/threadRouteState";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import { activeThreadRouteState, withEchoNewThreadCommands } from "./chatRouteCommands";

function makeEvent(): KeyboardEvent {
  return {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

describe("withEchoNewThreadCommands", () => {
  it("routes chat.new directly to the destination picker and preserves unrelated commands", () => {
    const nativeOther = vi.fn();
    const openCommandPalette = vi.fn();
    const handleNewThread = vi.fn(async () => null);
    const claim = vi.fn();
    const commands = withEchoNewThreadCommands(
      {
        "chat.new": vi.fn(),
        "chat.newLocal": vi.fn(),
        "preview.toggle": nativeOther,
      },
      {
        readRouteTarget: () => null,
        readProjects: () => [],
        readThreadShell: () => null,
        handleNewThread,
        openCommandPalette,
        claim,
      },
    );

    const event = makeEvent();
    commands["chat.new"](event);
    expect(claim).toHaveBeenCalledWith(event);
    expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
    expect(handleNewThread).not.toHaveBeenCalled();

    commands["preview.toggle"]?.(event);
    expect(nativeOther).toHaveBeenCalledOnce();
  });

  it("starts chat.newLocal in the active thread's project and falls back when it disappears", () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("proj-1");
    const threadId = ThreadId.make("thread-1");
    const openCommandPalette = vi.fn();
    const handleNewThread = vi.fn(async () => null);
    const claim = vi.fn();

    const projects = [
      { id: projectId, environmentId, title: "Project 1", workspaceRoot: "/work/proj-1" },
    ];
    const commands = withEchoNewThreadCommands(
      { "chat.new": vi.fn(), "chat.newLocal": vi.fn() },
      {
        readRouteTarget: () => ({
          kind: "server",
          threadRef: { environmentId, threadId },
        }),
        readProjects: () => projects,
        readThreadShell: () => ({ environmentId, projectId }),
        handleNewThread,
        openCommandPalette,
        claim,
      },
    );

    commands["chat.newLocal"](makeEvent());
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith({ environmentId, projectId });
    expect(openCommandPalette).not.toHaveBeenCalled();

    projects.length = 0;
    commands["chat.newLocal"](makeEvent());
    expect(handleNewThread).toHaveBeenCalledTimes(1);
    expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
  });

  it("records the selected Space and distinguishes explicit Root from missing history", () => {
    const spaceId = SpaceId.make("space-1");
    const previous = useSidebarScopeStore.getState().activeSpaceId;
    try {
      for (const activeSpaceId of [spaceId, null]) {
        useSidebarScopeStore.setState({ activeSpaceId });
        const history = activeThreadRouteState();
        expect(history).toEqual({ echoThreadScope: { spaceId: activeSpaceId } });
        expect(readThreadRouteScope(history.echoThreadScope)).toBe(activeSpaceId);
      }
      expect(readThreadRouteScope(undefined)).toBeUndefined();
    } finally {
      useSidebarScopeStore.setState({ activeSpaceId: previous });
    }
  });
});
