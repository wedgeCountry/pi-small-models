import type { Delta } from "./diff.ts";

export function renderDelta(file: string, delta: Delta): string {
  const counts = `+${delta.plus}/-${delta.minus}`;
  if (!delta.lineRanges) return `${file} ${counts}`;
  const [from, to] = delta.lineRanges;
  return `${file} ${counts} lines ${from}-${to}`;
}
