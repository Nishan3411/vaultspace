/** Room between two folders on the wall, and the least width a folder needs for its name, in pixels. */
export const SPACE = 24, NAME = 92, SEAM = 6;
const DOORS = [[76, 55], [58, 42], [44, 32], [30, 22]] as const;

/** The width that folders with so many files need side by side. */
export const span = (counts: number[], door: readonly [number, number], rows: number): number => counts.reduce((sum, n) => sum + Math.max(NAME, Math.ceil(n / rows) * (door[0] + SEAM)), (counts.length - 1) * SPACE);

/**
 * The biggest doors, and the fewest rows of them, with which all folders stand side by side.
 * `rows` is 0 where the folders have to stand below each other, as on a phone.
 */
export function arrange(counts: number[], width: number): { door: readonly [number, number]; rows: number } {
  const total = counts.reduce((a, b) => a + b, 0), most = Math.max(...counts);
  if (width >= 620) for (const door of DOORS) for (let rows = Math.min(3, most); rows * (door[1] + SEAM) <= 330; rows++) if (span(counts, door, rows) <= width) return { door, rows };
  return { door: total <= 40 ? DOORS[1] : total <= 160 ? DOORS[2] : DOORS[3], rows: 0 };
}
