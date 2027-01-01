import { describe, expect, it } from "vitest";
import { arrange, span } from "../src/lib/doors";

describe("the wall of small doors", () => {
  it("puts all folders side by side, with big doors for few files", () => {
    const counts = [14, 6, 4, 3, 2, 2, 2], { door, rows } = arrange(counts, 1094);
    expect(door[0]).toBe(76);
    expect(span(counts, door, rows)).toBeLessThanOrEqual(1094);
  });
  it("never needs more width than there is, and stays low", () => {
    for (let files = 1; files <= 420; files += 7) for (const width of [620, 760, 1000, 1500]) {
      const counts = [Math.ceil(files / 2), Math.ceil(files / 3), Math.ceil(files / 6)], { door, rows } = arrange(counts, width);
      if (!rows) continue;
      expect(span(counts, door, rows)).toBeLessThanOrEqual(width);
      expect(rows * (door[1] + 6)).toBeLessThanOrEqual(330);
    }
  });
  it("puts the folders below each other on a phone, or when there are too many", () => {
    expect(arrange([14, 6], 330).rows).toBe(0);
    expect(arrange(Array.from({ length: 30 }, () => 3), 1100).rows).toBe(0);
  });
});
