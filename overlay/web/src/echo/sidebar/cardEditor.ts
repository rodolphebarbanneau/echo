import type {
  SidebarCardField,
  SidebarRowItemId,
  SidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import {
  ActivityIcon,
  CircleCheckIcon,
  ClockIcon,
  FlagIcon,
  FoldersIcon,
  GaugeIcon,
  InboxIcon,
  LayersIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  ShapesIcon,
  TagsIcon,
  TargetIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import type { ROW_DEFAULTS, RowKind } from "./layout";

export const cardFieldIcons = {
  icon: ShapesIcon,
  goals: TargetIcon,
  progress: GaugeIcon,
  pending: InboxIcon,
  working: LoaderCircleIcon,
  activity: ActivityIcon,
  projects: FoldersIcon,
  age: ClockIcon,
  checks: ListChecksIcon,
  type: TagsIcon,
  status: CircleCheckIcon,
  space: LayersIcon,
  thread: MessageSquareIcon,
  due: FlagIcon,
  urgency: TriangleAlertIcon,
} satisfies Record<SidebarCardField, LucideIcon>;

export interface PreviewProps {
  readonly layout: SidebarRowLayout;
  readonly seed: number | null;
  readonly selectedId: string | null;
  readonly now: number;
  readonly inside: boolean;
}

// One mounted native editor per setting. Context survives its portaled dialogs,
// menus and drag overlay without coupling the native thread setting to Echo.
interface CardConfig {
  readonly id: "orchestrator-rows" | "space-rows" | "action-rows" | "goal-rows";
  readonly description: string;
  readonly labels: Partial<Record<SidebarRowItemId, string>>;
  readonly layout: SidebarRowLayout;
  readonly defaults: (typeof ROW_DEFAULTS)[RowKind];
  readonly save: (layout: SidebarRowLayout) => void;
  readonly preview: (props: PreviewProps) => ReactNode;
}

export const SidebarCardEditor = createContext<CardConfig | null>(null);
export function useSidebarCardEditor() {
  return useContext(SidebarCardEditor);
}
