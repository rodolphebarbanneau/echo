import type { SpaceId } from "@echo/contracts";
import { useSyncExternalStore } from "react";
import { useEcho } from "../EchoProvider";
import { goalsScopeForPaused } from "./outline";
import type { OutlineSection } from "./useSidebarOutline";

type Section = "active" | OutlineSection;
const key = "echo.sidebar.disclosures.v1";
const listeners = new Set<() => void>();

function read() {
  const values = new Map<string, boolean>();
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    if (saved && typeof saved === "object") {
      for (const [id, value] of Object.entries(saved)) {
        if (typeof value === "boolean" && !goalsScopeForPaused(id)) values.set(id, value);
      }
    }
  } catch {
    // Device storage can be disabled. Keep disclosures functional for the session.
  }
  return values;
}

let choices = read();
function refresh(event: StorageEvent) {
  if (event.key !== key && event.key !== null) return;
  choices = read();
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  if (!listeners.size) window.addEventListener("storage", refresh);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) window.removeEventListener("storage", refresh);
  };
}

function persist() {
  try {
    if (choices.size) window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(choices)));
    else window.localStorage.removeItem(key);
  } catch {
    // Fall back to the in-memory choices.
  }
  for (const notify of listeners) notify();
}

export function useSidebarDisclosure(spaceId: SpaceId | null, section: Section) {
  const { activeMasterEnvironmentId } = useEcho();
  const id = JSON.stringify([activeMasterEnvironmentId, spaceId, section]);
  const defaultExpanded = section !== "active";
  const expanded = useSyncExternalStore(subscribe, () => choices.get(id) ?? defaultExpanded);
  const setExpanded = (value: boolean) => {
    if (value === defaultExpanded) choices.delete(id);
    else choices.set(id, value);
    persist();
  };
  return [expanded, setExpanded] as const;
}
