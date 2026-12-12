import { useState, type SetStateAction } from "react";
import { useEcho } from "../EchoProvider";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { extractActionIdFromPath } from "./scope";
import { useEffectiveSpaceId } from "./useEffectiveSpaceId";

/** A detail page has the full queue. The discovery query belongs to its source workspace. */
export function useSidebarSearch() {
  const { activeMasterEnvironmentId } = useEcho();
  const spaceId = useEffectiveSpaceId();
  const { pathname } = useShownWorkspacePathname();
  const key = JSON.stringify([
    activeMasterEnvironmentId,
    spaceId,
    !!extractActionIdFromPath(pathname),
  ]);
  const [queries, setQueries] = useState<Record<string, string>>({});
  const update = (value: SetStateAction<string>) => {
    setQueries((current) => ({
      ...current,
      [key]: typeof value === "function" ? value(current[key] ?? "") : value,
    }));
  };
  return [queries[key] ?? "", update] as const;
}
