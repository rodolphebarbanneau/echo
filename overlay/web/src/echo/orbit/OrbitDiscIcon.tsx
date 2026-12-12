import { SpaceIcon } from "../components/SpaceIcon";
import type { OrbitSpaceModel } from "./orbitTypes";

/** Photos fill the disc at every zoom level. Glyphs keep their inset and legible minimum. */
export function OrbitDiscIcon({
  space,
  diameter,
}: {
  readonly space: OrbitSpaceModel;
  readonly diameter: number;
}) {
  if (!space.record?.icon) return <span>{space.initials}</span>;
  const size =
    space.record.icon.kind === "image" ? diameter : Math.max(14, Math.round(diameter * 0.78));
  return <SpaceIcon space={space.record} size={size} />;
}
