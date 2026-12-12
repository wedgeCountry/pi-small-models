export interface Hunk {
  start: number;
  end: number;
  delta: number;
}

export type RegionRelocation =
  | { action: "keep"; start: number; end: number }
  | { action: "shift"; start: number; end: number }
  | { action: "invalidate" };

export function relocateRegion(start: number, end: number, hunk: Hunk): RegionRelocation {
  if (end <= hunk.start) return { action: "keep", start, end };
  if (start >= hunk.end) return { action: "shift", start: start + hunk.delta, end: end + hunk.delta };
  return { action: "invalidate" };
}

export function relocateAll(regions: ReadonlyArray<readonly [number, number]>, hunks: readonly Hunk[]): RegionRelocation[] {
  const ordered = [...hunks].sort((a, b) => b.start - a.start);
  return regions.map(([start, end]) => {
    let currentStart = start;
    let currentEnd = end;
    for (const hunk of ordered) {
      const result = relocateRegion(currentStart, currentEnd, hunk);
      if (result.action === "invalidate") return result;
      currentStart = result.start;
      currentEnd = result.end;
    }
    return { action: currentStart === start && currentEnd === end ? "keep" : "shift", start: currentStart, end: currentEnd };
  });
}
