import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { editFile } from "../../src/tools/edit.ts";
import { writeFile } from "../../src/tools/write.ts";
import { insertText } from "../../src/tools/insert.ts";
import { Sandbox } from "../../src/sandbox/sandbox.ts";
import { registerPythonProfile } from "../../src/cace/py/profile.ts";
import {
  commitForMutation,
  gateForMutation,
  isGatedTarget,
  recordReadObservation,
  resetCaceSession,
  setCaceGateEnabled,
} from "../../src/cace/host/index.ts";
import { defaultGate } from "../../src/cace/core/index.ts";
import { makeFixture, cleanupFixture } from "../fixtures.ts";

registerPythonProfile();

function setup(t: import("node:test").TestContext, files: Record<string, string>): Promise<string> {
  return makeFixture(files).then((dir) => {
    t.after(() => cleanupFixture(dir));
    t.after(() => {
      setCaceGateEnabled(false);
      resetCaceSession();
    });
    return dir;
  });
}

test("gate flag off: .py targets are not gated and edits carry no delta", async (t) => {
  const dir = await setup(t, { "a.py": "x = 1\n" });
  setCaceGateEnabled(false);
  assert.equal(isGatedTarget("a.py"), false);
  const outcome = await editFile(new Sandbox(dir), path.join(dir, "a.py"), "x = 1", "x = 2");
  assert.equal(outcome.delta, undefined);
  assert.deepEqual(defaultGate.ledger.knowledgeState(), []);
});

test("gate flag on: only .py targets route to the python profile", async (t) => {
  await setup(t, {});
  setCaceGateEnabled(true);
  assert.equal(isGatedTarget("pkg/mod.py"), true);
  assert.equal(isGatedTarget("pkg/mod.pyi"), true);
  assert.equal(isGatedTarget("pkg/mod.ts"), false);
  assert.equal(isGatedTarget("README.md"), false);
});

test("gated edit after a recorded read succeeds, commits, and returns a micro-delta", async (t) => {
  const dir = await setup(t, { "a.py": "x = 1\ny = 2\n" });
  setCaceGateEnabled(true);
  const file = path.join(dir, "a.py");
  await recordReadObservation(file);
  assert.equal(defaultGate.ledger.latestRead(file)?.stamps[`file:${file}`] !== undefined, true);

  const outcome = await editFile(new Sandbox(dir), file, "x = 1", "x = 10\nnew = 3");
  assert.match(outcome.delta ?? "", /a\.py \+2\/-1 lines 1-2/);
  assert.deepEqual(defaultGate.ledger.knowledgeState(), []);
  assert.equal(await fs.readFile(file, "utf8"), "x = 10\nnew = 3\ny = 2\n");
});

test("gated edit fails closed with STALE_BASE when the file changed since the recorded read", async (t) => {
  const dir = await setup(t, { "a.py": "x = 1\n" });
  setCaceGateEnabled(true);
  const file = path.join(dir, "a.py");
  await recordReadObservation(file);
  await fs.writeFile(file, "x = 999\n", "utf8");

  await assert.rejects(
    () => editFile(new Sandbox(dir), file, "x = 1", "x = 2"),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match((err as Error).message, /STALE_BASE/);
      return true;
    }
  );
  assert.equal(await fs.readFile(file, "utf8"), "x = 999\n");
});

test("gated write and insert pass the gate and bump the graph version", async (t) => {
  const dir = await setup(t, { "a.py": "x = 1\n" });
  setCaceGateEnabled(true);
  const file = path.join(dir, "a.py");

  await writeFile(new Sandbox(dir), file, "x = 2\n");
  await insertText(new Sandbox(dir), file, 1, "y = 3");
  assert.equal(await fs.readFile(file, "utf8"), "x = 2\ny = 3\n");
  assert.equal(defaultGate.journal.entriesFor(file).length, 2);
});

test("non-python files bypass the gate even when the flag is on", async (t) => {
  const dir = await setup(t, { "a.ts": "const x = 1;\n" });
  setCaceGateEnabled(true);
  const file = path.join(dir, "a.ts");
  await recordReadObservation(file);
  await fs.writeFile(file, "const x = 999;\n", "utf8");
  const outcome = await editFile(new Sandbox(dir), file, "const x = 999;", "const x = 2;");
  assert.equal(outcome.delta, undefined);
  assert.equal(await fs.readFile(file, "utf8"), "const x = 2;\n");
});

test("gateForMutation surfaces StaleBaseError as a formatted tool error", async (t) => {
  const dir = await setup(t, { "a.py": "x = 1\n" });
  setCaceGateEnabled(true);
  const file = path.join(dir, "a.py");
  await recordReadObservation(file);
  await fs.writeFile(file, "x = 2\n", "utf8");
  await assert.rejects(() => gateForMutation(file, "edit"), /STALE_BASE/);
  await commitForMutation(file, "edit");
});
