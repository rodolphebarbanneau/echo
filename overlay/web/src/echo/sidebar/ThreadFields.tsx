import {
  BrainIcon,
  InboxIcon,
  LayersIcon,
  ListChecksIcon,
  ShapesIcon,
  TargetIcon,
} from "lucide-react";
import { SpaceIcon } from "../components/SpaceIcon";
import { useGT } from "../t3";
import { PendingBadge } from "./SidebarFields";
import type { ThreadField, ThreadMetadata } from "./threadMetadata";

export const threadFieldIcons = {
  spaceIcon: ShapesIcon,
  spaceName: LayersIcon,
  linkedGoal: TargetIcon,
  managed: BrainIcon,
  pendingActions: InboxIcon,
  review: ListChecksIcon,
} satisfies Record<ThreadField, typeof BrainIcon>;

export function isThreadField(id: string): id is ThreadField {
  return Object.hasOwn(threadFieldIcons, id);
}

function Managed() {
  const gt = useGT();
  return (
    <BrainIcon className="size-3.5 shrink-0 text-secondary-label" aria-label={gt`Managed thread`} />
  );
}

function Review({ round }: { readonly round: number }) {
  const gt = useGT();
  const label = round ? gt`Review round ${{ round }}` : gt`Review thread`;
  return (
    <span
      title={label}
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-1 text-secondary-label text-xs tabular-nums"
    >
      <ListChecksIcon className="size-3.5" />
      {round || null}
    </span>
  );
}

const SAMPLE: ThreadMetadata = {
  space: { name: "Studio", color: "#8465e0", icon: null },
  managed: true,
  reviewRound: 2,
  goals: "Web design",
  pending: 1,
};

/** Return null here, before native line folding, so irrelevant fields take no space. */
export function threadField(
  id: ThreadField,
  metadata: ThreadMetadata | undefined,
  preview?: boolean,
) {
  const values = preview ? SAMPLE : metadata;
  if (!values) return null;
  switch (id) {
    case "spaceIcon":
      return values.space ? <SpaceIcon space={values.space} size={15} /> : null;
    case "spaceName":
    case "linkedGoal": {
      const label = id === "spaceName" ? values.space?.name : values.goals;
      return label ? (
        <span
          className="min-w-0 max-w-max basis-0 grow-[100] truncate text-secondary-label text-xs"
          title={label}
        >
          {label}
        </span>
      ) : null;
    }
    case "pendingActions":
      return values.pending ? <PendingBadge count={values.pending} /> : null;
    case "managed":
      return values.managed ? <Managed /> : null;
    case "review":
      return values.reviewRound !== null ? <Review round={values.reviewRound} /> : null;
  }
}
