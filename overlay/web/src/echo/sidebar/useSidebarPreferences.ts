import { useEffect } from "react";
import { getClientSettings, updateClientSettings, useClientSettings } from "../t3";
import { migrateSidebarPreferences } from "./layout";

/** Render the upgraded layout immediately. Only the first reader of the original
 * snapshot may persist it, so a newer edit cannot be overwritten by this effect. */
export function useSidebarPreferences() {
  const stored = useClientSettings((s) => s.spaceSidebar);
  const spaceSidebar = migrateSidebarPreferences(stored);
  useEffect(() => {
    if (spaceSidebar !== stored && getClientSettings().spaceSidebar === stored) {
      void updateClientSettings({ spaceSidebar });
    }
  }, [stored, spaceSidebar]);
  return spaceSidebar;
}
