import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { MutationGate } from "../../src/cace/core/gate/gate.ts";
import { StaleBaseError } from "../../src/cace/core/ledger/ledger.ts";
import { stampFile } from "../../src/cace/core/stamps/hashStore.ts";
import { makeFixture, cleanupFixture } from "../fixtures.ts";

test("gate fails closed with StaleBaseError when the file changed since the recorded read", async (t) => {
  const dir = await makeFixture({ "a.py": "x = 1\n" });
  t.after(() => cleanupFixture(dir));
  const file = path.join(dir, "a.py");
  const gate = new MutationGate();
  gate.ledger.recordRead(file, await stampFile(file));

  await fs.writeFile(file, "x = 2\n", "utf8");

  await assert.rejects(() => gate.gateMutation(file, "edit"), (err: unknown) => {
    assert.ok(err instanceof StaleBaseError);
    assert.equal(err.tool, "edit");
    return true;
  });
});

test("gate passes when the read is fresh, snapshots the journal, and commit invalidates the read", async (t) => {
  const dir = await makeFixture({ "a.py": "x = 1\n" });
  t.after(() => cleanupFixture(dir));
  const file = path.join(dir, "a.py");
  const gate = new MutationGate();
  const read = gate.ledger.recordRead(file, await stampFile(file));

  await gate.gateMutation(file, "edit");
  assert.deepEqual(gate.journal.entriesFor(file), ["jrn:0001"]);

  await fs.writeFile(file, "x = 2\n", "utf8");
  const report = await gate.commitMutation(file, "edit");

  assert.match(report.newStamp, /^sha256:[0-9a-f]{64}$/);
  assert.equal(report.graphVersion, 1);
  assert.deepEqual(report.invalidated, [read.id]);
  assert.deepEqual(gate.ledger.knowledgeState(), []);
});

test("gate passes without any read observation (non-strict v1) and on a not-yet-existing file", async (t) => {
  const dir = await makeFixture({});
  t.after(() => cleanupFixture(dir));
  const gate = new MutationGate();
  const file = path.join(dir, "new.py");
  await gate.gateMutation(file, "write");
  await fs.writeFile(file, "x = 1\n", "utf8");
  const report = await gate.commitMutation(file, "write");
  assert.equal(report.graphVersion, 1);
});

test("edit-of-edit chain: each commit re-stamps and the next gate sees the new state", async (t) => {
  const dir = await makeFixture({ "a.py": "x = 1\n" });
  t.after(() => cleanupFixture(dir));
  const file = path.join(dir, "a.py");
  const gate = new MutationGate();

  gate.ledger.recordRead(file, await stampFile(file));
  await gate.gateMutation(file, "edit");
  await fs.writeFile(file, "x = 2\n", "utf8");
  await gate.commitMutation(file, "edit");

  gate.ledger.recordRead(file, await stampFile(file));
  await gate.gateMutation(file, "edit");
  await fs.writeFile(file, "x = 3\n", "utf8");
  const report = await gate.commitMutation(file, "edit");
  assert.equal(report.graphVersion, 2);
});
