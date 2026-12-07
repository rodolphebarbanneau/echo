# Echo's mark

The mark reads as an orbit, a body on it, and a dark centre. The owner chose it by tuning it by hand; it is iterated on, never restarted. The Brand view of the mock-up shows its construction, its clear space, its colours, the app icon, the name and what not to do with it.

## Geometry

Drawn on a canvas of 120, centred on 60. One unit is 2, the orbit's stroke. The view box is `17 17 86 86`. From the back:

| Part | Drawing | Colour |
|---|---|---|
| Line of sight | `M20 100L100 20`, 2 wide | yellow `#ffb000` |
| Orbit | radius 40, stroke 2, open: its ends stop one stroke of arc past the square's corners. `M95.85 42.25A40 40 0 1 1 77.75 24.15` | ink |
| Body | a square of 16, centred on the orbit at 45°: `x=80.28 y=23.72` | blue `#3d7bff` |
| Red square | side 16, one corner at the centre, under the disc: `M60 44h16v16H60Z` | red `#ff4322` |
| Disc | an ink ring of outer radius 24 with a dark centre of radius 12: a circle of radius 18, stroke 12 | ink |

The ink is `#f5f5f5` on a dark ground and `#18181b` on a light one.

The red square's edges lie inside the disc, so no seam shows. The dark centre shows a quarter of it.

## Sizes and places

- Below 44 px the orbit and the line of sight are drawn one pixel wide.
- A browser tab shows the mark alone, with no tile behind it, its ink following light or dark.
- The app icon is the mark on a dark tile with rounded corners.
- The mark is not drawn at the centre of the orbit view: the centre is empty. It stands in the bar, at the start of the path.

## Files

In `brand/`:

| File | Use |
|---|---|
| `echo-mark.svg` | The mark on a dark ground. |
| `echo-mark-on-white.svg` | The mark on a light ground. |
| `echo-app-icon.svg` | The app icon. |
| `echo-tab-icon.svg` | The browser tab's icon; the mock-up uses it. |

## Where it stands

Decided by the owner: the geometry and the colours above, the tab icon with no tile, and no mark at the centre of the orbit view.

Proposals on the Brand page, not decided: a clear space of 8 units, a smallest size of 12 px, the mark at 68% of the app icon's tile, and the name set at 0.8 of the mark's height. In the tab icon, lines one pixel wide at 16 px are a proposal too.
