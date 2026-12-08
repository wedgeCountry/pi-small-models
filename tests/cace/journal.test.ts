import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { UndoJournal } from "../../src/cace/core/journal/undo.ts";
import { makeFixture, cleanupFixture } from "../fixtures.ts";

test("snapshot returns sequential journal ids and entriesFor lists them per file", async (t) => {
  const dir = await makeFixture({ "a.py": "one\n", "b.py": "two\n" });
  t.after(() => cleanupFixture(dir));
  const journal = new UndoJournal();
  const fileA = path.join(dir, "a.py");
  const fileB = path.join(dir, "b.py");
  assert.equal(journal.snapshot(fileA, "one\n"), "jrn:0001");
  assert.equal(journal.snapshot(fileB, "two\n"), "jrn:0002");
  assert.equal(journal.snapshot(fileA, "one-changed\n"), "jrn:0003");
  assert.deepEqual(journal.entriesFor(fileA), ["jrn:0001", "jrn:0003"]);
  assert.deepEqual(journal.entriesFor(fileB), ["jrn:0002"]);
});

test("restore writes back the newest snapshot byte-identically and consumes it", async (t) => {
  const dir = await makeFixture({ "a.py": "original\n" });
  t.after(() => cleanupFixture(dir));
  const journal = new UndoJournal();
  const file = path.join(dir, "a.py");
  journal.snapshot(file, "original\n");
  await fs.writeFile(file, "mutated\n", "utf8");
  assert.equal(await journal.restore(file), true);
  assert.equal(await fs.readFile(file, "utf8"), "original\n");
  assert.deepEqual(journal.entriesFor(file), []);
  assert.equal(await journal.restore(file), false);
});

test("restore uses the newest snapshot when several exist for the same file", async (t) => {
  const dir = await makeFixture({ "a.py": "v1\n" });
  t.after(() => cleanupFixture(dir));
  const journal = new UndoJournal();
  const file = path.join(dir, "a.py");
  journal.snapshot(file, "v1\n");
  journal.snapshot(file, "v2\n");
  await fs.writeFile(file, "v3\n", "utf8");
  await journal.restore(file);
  assert.equal(await fs.readFile(file, "utf8"), "v2\n");
});

test("ring buffer enforces the cap and drops the oldest entries", async (t) => {
  const dir = await makeFixture({ "a.py": "", "b.py": "" });
  t.after(() => cleanupFixture(dir));
  const journal = new UndoJournal(3);
  const fileA = path.join(dir, "a.py");
  const fileB = path.join(dir, "b.py");
  journal.snapshot(fileA, "a1");
  journal.snapshot(fileA, "a2");
  journal.snapshot(fileB, "b1");
  journal.snapshot(fileA, "a3");
  journal.snapshot(fileB, "b2");
  assert.equal(journal.size, 3);
  assert.deepEqual(journal.entriesFor(fileA), ["jrn:0004"]);
  assert.deepEqual(journal.entriesFor(fileB), ["jrn:0003", "jrn:0005"]);
});
