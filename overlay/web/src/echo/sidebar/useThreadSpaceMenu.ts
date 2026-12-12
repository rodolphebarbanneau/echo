import { selectActiveSpaces, selectThreadAssignment } from "@echo/client-runtime/state/spaces";
import { ECHO_RPC_METHODS, type SpaceId } from "@echo/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ContextMenuItem } from "@t3tools/contracts";
import { useEcho } from "../EchoProvider";
import { toastManager, useGT } from "../t3";
import { indexSpaces } from "./scope";
import { projectKey } from "./workspaces";

type MoveId = `space-move:${number}`;

export function useThreadSpaceMenu() {
  const { state, mutate } = useEcho();
  const gt = useGT();
  return (thread: EnvironmentThreadShell, canOperate: boolean) => {
    const { environmentId, id: threadId, projectId } = thread;
    const assignment = selectThreadAssignment(state, environmentId, threadId);
    const current = assignment?.spaceId ?? null;
    const eligible = indexSpaces(state).get(projectKey(environmentId, projectId));
    const targets: { id: SpaceId | null; label: string }[] = [
      { id: null, label: gt`Outside Spaces` },
      ...selectActiveSpaces(state)
        .filter((space) => eligible?.has(space.id))
        .map((space) => ({ id: space.id, label: space.name })),
    ];
    if (current !== null && !eligible?.has(current)) {
      targets.push({
        id: current,
        label: state.spaces.get(current)?.name ?? gt`Unavailable Space`,
      });
    }

    return {
      extend<T extends string>(
        items: readonly ContextMenuItem<T>[],
      ): readonly ContextMenuItem<T | MoveId>[] {
        if (!canOperate || !state.hydrated || targets.length === 1) return items;
        const move: ContextMenuItem<MoveId> = {
          id: "space-move:-1",
          label: gt`Move to Space…`,
          disabled: state.status !== "connected",
          children: targets.map(({ id, label }, index) => ({
            id: `space-move:${index}` as const,
            label,
            checked: current === id,
            disabled: current === id,
          })),
        };
        const index = items.findLastIndex((item) =>
          [
            "rename",
            "regenerate-title",
            "organize",
            "group",
            "move-workspace",
            "turn-into-project",
          ].includes(item.id),
        );
        if (index < 0) return [...items, move];
        return [...items.slice(0, index + 1), move, ...items.slice(index + 1)];
      },
      isMove(id: string): id is MoveId {
        return id.startsWith("space-move:");
      },
      async apply(id: MoveId) {
        const target = targets[Number(id.slice("space-move:".length))];
        if (!canOperate || !target || target.id === current) return;
        try {
          await mutate(ECHO_RPC_METHODS.spacesAssignThread, {
            environmentId,
            threadId,
            projectId,
            mode: "move",
            spaceId: target.id,
            expectedRevision: assignment?.revision ?? 0,
          });
          toastManager.add({ type: "success", title: gt`Moved to ${{ space: target.label }}` });
        } catch (reason) {
          toastManager.add({
            type: "error",
            title: gt`Could not move thread`,
            description: reason instanceof Error ? reason.message : String(reason),
          });
        }
      },
    };
  };
}
