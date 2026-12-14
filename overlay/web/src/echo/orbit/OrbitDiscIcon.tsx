import { SpaceIcon } from "../components/SpaceIcon";
import type { OrbitSpaceModel } from "./orbitTypes";

// The native monogram draws text at 8.25/16 of its tile. At 64% the letters
// match Orbit's automatic initials (33% of the disc diameter).
const discScale = { image: 1, monogram: 0.64, lucide: 0.5, emoji: 0.5 };

/** Only photos reach the rim. Scale glyphs with the disc, including during zoom. */
export function OrbitDiscIcon({
  space,
  diameter,
}: {
  readonly space: OrbitSpaceModel;
  readonly diameter: number;
}) {
  const record = space.record;
  if (!record?.icon) return <span>{space.initials}</span>;
  return (
    <SpaceIcon
      space={record}
      size={diameter * discScale[record.icon.kind]}
      fallback={space.initials}
    />
  );
}
