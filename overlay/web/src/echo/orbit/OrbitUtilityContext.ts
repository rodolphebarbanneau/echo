import { createContext, useContext, type ReactNode } from "react";

/** Only route entries opened from Orbit decorate native utility breadcrumbs. */
export const OrbitUtilityContext = createContext<{
  readonly root: ReactNode;
  readonly history: ReactNode;
} | null>(null);

export function useOrbitUtility() {
  return useContext(OrbitUtilityContext);
}
