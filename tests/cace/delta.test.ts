import { test } from "node:test";
import assert from "node:assert/strict";
import { computeDelta } from "../../src/cace/core/delta/diff.ts";
import { renderDelta } from "../../src/cace/core/delta/render.ts";

test("identical inputs produce a zero delta with no line range", () => {
  assert.deepEqual(computeDelta("a\nb\n", "a\nb\n"), { plus: 0, minus: 0, lineRanges: null });
});

test("insertion in the middle reports plus count and 1-based line range", () => {
  const delta = computeDelta("a\nb\nc\n", "a\nx\ny\nb\nc\n");
  assert.equal(delta.plus, 2);
  assert.equal(delta.minus, 0);
  assert.deepEqual(delta.lineRanges, [2, 3]);
});

test("deletion reports minus count", () => {
  const delta = computeDelta("a\nb\nc\n", "a\nc\n");
  assert.equal(delta.plus, 0);
  assert.equal(delta.minus, 1);
  assert.deepEqual(delta.lineRanges, [2, 2]);
});

test("CRLF/LF differences alone do not count as changes", () => {
  const delta = computeDelta("a\r\nb\r\n", "a\nb\n");
  assert.deepEqual(delta, { plus: 0, minus: 0, lineRanges: null });
});

test("renderDelta formats the notification fragment", () => {
  assert.equal(renderDelta("pkg/mod.py", { plus: 12, minus: 9, lineRanges: [40, 58] }), "pkg/mod.py +12/-9 lines 40-58");
  assert.equal(renderDelta("pkg/mod.py", { plus: 0, minus: 0, lineRanges: null }), "pkg/mod.py +0/-0");
});
