export interface Delta {
  plus: number;
  minus: number;
  lineRanges: [number, number] | null;
}

function toLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

export function computeDelta(before: string, after: string): Delta {
  const a = toLines(before);
  const b = toLines(after);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;

  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const minus = endA - start;
  const plus = endB - start;
  const lineRanges: [number, number] | null =
    plus === 0 && minus === 0 ? null : [start + 1, start + Math.max(plus, minus)];

  return { plus, minus, lineRanges };
}
