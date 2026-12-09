const IDENTICON_ACCENTS = [
  "#6366f1",
  "#3b82f6",
  "#06b6d4",
  "#10b981",
  "#14b8a6",
  "#f59e0b",
  "#f97316",
  "#f43f5e",
  "#ec4899",
  "#8b5cf6",
] as const;

function fnv1a32(input: string, offset = 0x811c9dc5): number {
  let hash = offset >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export interface IdenticonSpec {
  readonly accent: string;
  readonly cells: ReadonlyArray<{ readonly row: number; readonly col: number }>;
}

/**
 * Generates a deterministic 5x5 vertically symmetric GitHub-style identicon from an environment
 * alias/ID seed, guaranteed to have balanced visual density (8..17 cells).
 */
export function generateIdenticon(seed: string): IdenticonSpec {
  const normalized = seed.trim() || "echo-workspace";
  const h1 = fnv1a32(normalized, 0x811c9dc5);
  const h2 = fnv1a32(`${normalized}#identicon`, 0x9e3779b9 ^ h1);
  const accent = IDENTICON_ACCENTS[h1 % IDENTICON_ACCENTS.length] ?? IDENTICON_ACCENTS[0];

  const grid: Array<Array<boolean>> = Array.from({ length: 5 }, () =>
    Array.from({ length: 5 }, () => false),
  );
  let filled = 0;
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const bitIndex = row * 3 + col;
      const on = (((h2 >>> bitIndex) ^ (h1 >>> (bitIndex + 7))) & 1) === 1;
      if (on) {
        grid[row]![col] = true;
        grid[row]![4 - col] = true;
        filled += col === 2 ? 1 : 2;
      }
    }
  }

  // Ensure balanced vertical span so top and bottom halves both carry weight
  const hasTopHalf = grid[0]!.some(Boolean) || grid[1]!.some(Boolean);
  const hasBottomHalf = grid[3]!.some(Boolean) || grid[4]!.some(Boolean);
  if (!hasTopHalf) {
    grid[1]![1] = true;
    grid[1]![3] = true;
    filled += 2;
  }
  if (!hasBottomHalf) {
    grid[3]![1] = true;
    grid[3]![3] = true;
    filled += 2;
  }

  // Ensure recognizable balanced density (never blank, never a solid square)
  const fallbackCoords: ReadonlyArray<readonly [number, number]> = [
    [2, 2],
    [1, 1],
    [3, 1],
    [0, 2],
    [4, 2],
    [2, 0],
  ];
  for (const [row, col] of fallbackCoords) {
    if (filled >= 9) break;
    if (!grid[row]![col]) {
      grid[row]![col] = true;
      grid[row]![4 - col] = true;
      filled += col === 2 ? 1 : 2;
    }
  }

  const trimCoords: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [4, 0],
    [0, 1],
    [4, 1],
    [2, 0],
  ];
  for (const [row, col] of trimCoords) {
    if (filled <= 16) break;
    if (grid[row]![col]) {
      grid[row]![col] = false;
      grid[row]![4 - col] = false;
      filled -= col === 2 ? 1 : 2;
    }
  }

  const cells: Array<{ readonly row: number; readonly col: number }> = [];
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      if (grid[row]![col]) cells.push({ row, col });
    }
  }
  return { accent, cells };
}
