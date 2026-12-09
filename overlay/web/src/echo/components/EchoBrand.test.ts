import { describe, expect, it } from "vite-plus/test";
import { generateIdenticon } from "./identicon";

describe("generateIdenticon", () => {
  it("is deterministic for a given environment seed and produces symmetric 5x5 cells", () => {
    const first = generateIdenticon("env_local_master:DESKTOP-R1474E7");
    const second = generateIdenticon("env_local_master:DESKTOP-R1474E7");
    expect(first).toEqual(second);
    expect(first.cells.length).toBeGreaterThanOrEqual(8);
    expect(first.cells.length).toBeLessThanOrEqual(17);

    const cellSet = new Set(first.cells.map((c) => `${c.row},${c.col}`));
    for (const { row, col } of first.cells) {
      expect(cellSet.has(`${row},${4 - col}`)).toBe(true);
    }
    expect(first.cells.some((c) => c.row <= 1)).toBe(true);
    expect(first.cells.some((c) => c.row >= 3)).toBe(true);
  });

  it("produces distinct avatars across different environment seeds", () => {
    const a = generateIdenticon("env_alpha:MacBook-Pro");
    const b = generateIdenticon("env_beta:vps-eu-west-1");
    const c = generateIdenticon("env_gamma:workstation-linux");
    const signatures = new Set(
      [a, b, c].map(
        (spec) => `${spec.accent}:${spec.cells.map((cell) => `${cell.row},${cell.col}`).join("|")}`,
      ),
    );
    expect(signatures.size).toBe(3);
  });
});
