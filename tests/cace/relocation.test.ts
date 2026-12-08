import { test } from "node:test";
import assert from "node:assert/strict";
import { relocateAll, relocateRegion, type Hunk } from "../../src/cace/py/relocation.ts";

const hunk = (start: number, end: number, delta: number): Hunk => ({ start, end, delta });

test("region entirely before the hunk is unchanged", () => {
  assert.deepEqual(relocateRegion(0, 10, hunk(20, 30, 5)), { action: "keep", start: 0, end: 10 });
});

test("region entirely after the hunk shifts by delta", () => {
  assert.deepEqual(relocateRegion(30, 40, hunk(20, 30, 5)), { action: "shift", start: 35, end: 45 });
  assert.deepEqual(relocateRegion(30, 40, hunk(20, 30, -7)), { action: "shift", start: 23, end: 33 });
});

test("region overlapping the hunk is invalidated", () => {
  assert.deepEqual(relocateRegion(15, 25, hunk(20, 30, 5)), { action: "invalidate" });
  assert.deepEqual(relocateRegion(20, 30, hunk(20, 30, 5)), { action: "invalidate" });
});

test("zero-length insert at the region start shifts it, at the region end it does not", () => {
  assert.deepEqual(relocateRegion(10, 20, hunk(10, 10, 3)), { action: "shift", start: 13, end: 23 });
  assert.deepEqual(relocateRegion(10, 20, hunk(20, 20, 3)), { action: "keep", start: 10, end: 20 });
});

test("multi-hunk edits are applied from the file end backward", () => {
  const hunks = [hunk(0, 5, 2), hunk(50, 60, -3)];
  const results = relocateAll([[10, 20], [70, 80]], hunks);
  assert.deepEqual(results[0], { action: "shift", start: 12, end: 22 });
  assert.deepEqual(results[1], { action: "shift", start: 69, end: 79 });
});

test("relocation never produces a wrong pointer: overlap anywhere in the chain invalidates", () => {
  const results = relocateAll([[8, 55]], [hunk(0, 5, 2), hunk(50, 60, -3)]);
  assert.deepEqual(results[0], { action: "invalidate" });
});
