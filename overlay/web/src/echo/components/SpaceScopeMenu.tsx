import type { Space } from "@echo/contracts";
import { SettingsScopeMenu, useGT } from "../t3";
import { SpaceIcon } from "./SpaceIcon";

const spaceValue = (space: Space) => `space:${space.id}`;

/** Match the native project picker, including keyboard search on long lists. */
export function SpaceScopeMenu({
  spaces,
  selected,
  onSelect,
  onSelectAll,
}: {
  readonly spaces: readonly Space[];
  /** null is the overview, undefined means an explicit Space is unavailable. */
  readonly selected: Space | null | undefined;
  readonly onSelect: (id: string) => void;
  readonly onSelectAll?: () => void;
}) {
  const gt = useGT();
  const allOption = onSelectAll ? { value: "all", label: gt`All spaces` } : null;
  return (
    <SettingsScopeMenu
      ariaLabel={gt`Space scope`}
      icon={selected && <SpaceIcon space={selected} size={14} />}
      label={selected === null ? gt`All spaces` : (selected?.name ?? gt`Unavailable space`)}
      value={selected ? spaceValue(selected) : selected === null ? "all" : ""}
      onChange={(value) => {
        if (value === allOption?.value) return onSelectAll?.();
        const space = spaces.find((entry) => spaceValue(entry) === value);
        if (space) onSelect(space.id);
      }}
      searchLabel={gt`Search spaces`}
      allOption={allOption}
      optionValues={spaces.map(spaceValue)}
      getOptions={() =>
        spaces.map((space) => ({
          value: spaceValue(space),
          label: space.name,
          icon: <SpaceIcon space={space} />,
          ...(space.status === "archived"
            ? { secondary: gt`Archived` }
            : space.pinned
              ? { secondary: gt`Pinned` }
              : {}),
        }))
      }
    />
  );
}
