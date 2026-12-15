import { FolderRootIcon } from "lucide-react";
import { SpaceIcon } from "../components/SpaceIcon";
import type { OrbitSpaceModel } from "./orbitTypes";

// The native monogram draws text at 8.25/16 of its tile. At 64% the letters
// match Orbit's automatic initials (33% of the disc diameter).
const discScale = { image: 1, monogram: 0.64, lucide: 0.5, emoji: 0.5 };

/** Root and Space identities in the canvas, picker and navigation. */
export function OrbitScopeIcon({
  space,
  size,
  disc = false,
}: {
  readonly space: OrbitSpaceModel;
  readonly size: number;
  readonly disc?: boolean;
}) {
  if (space.isLoose) {
    return (
      <FolderRootIcon aria-hidden="true" size={disc ? size * 0.44 : size} className="shrink-0" />
    );
  }
  const record = space.record;
  if (!disc) return record && <SpaceIcon space={record} size={size} />;
  // Only photos reach the rim. Scale glyphs with the disc, including during zoom.
  if (!record?.icon) return <span>{space.initials}</span>;
  return (
    <SpaceIcon space={record} size={size * discScale[record.icon.kind]} fallback={space.initials} />
  );
}
