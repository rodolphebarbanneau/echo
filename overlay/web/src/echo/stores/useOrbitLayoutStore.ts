import { useStore } from "zustand";
import { useEcho } from "../EchoProvider";
import type { OrbitLayoutState } from "./orbitLayoutStore";

/** Layout and workspace data must always come from the same Master session. */
export function useOrbitLayoutStore<T>(select: (state: OrbitLayoutState) => T): T {
  return useStore(useEcho().layout, select);
}
