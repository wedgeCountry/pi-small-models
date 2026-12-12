import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger, StaleBaseError } from "../../src/cace/core/ledger/ledger.ts";
import { fileStampKey } from "../../src/cace/core/ledger/observation.ts";
import { GraphVersion } from "../../src/cace/core/stamps/graphVersion.ts";

test("recordRead/latestRead track one read observation per file", () => {
  const ledger = new Ledger();
  const first = ledger.recordRead("a.py", "sha256:aaa");
  const second = ledger.recordRead("a.py", "sha256:bbb");
  assert.equal(ledger.latestRead("a.py")?.id, second.id);
  assert.notEqual(first.id, second.id);
  assert.equal(ledger.latestRead("b.py"), undefined);
});

test("assertFresh passes with no observation (non-strict v1), passes when fresh, throws StaleBaseError when stale", () => {
  const ledger = new Ledger();
  ledger.assertFresh("a.py", "sha256:current", "edit");
  ledger.recordRead("a.py", "sha256:old");
  ledger.assertFresh("a.py", "sha256:old", "edit");
  assert.throws(
    () => ledger.assertFresh("a.py", "sha256:current", "edit"),
    (err: unknown) => {
      assert.ok(err instanceof StaleBaseError);
      assert.equal(err.file, "a.py");
      assert.equal(err.expected, "sha256:old");
      assert.equal(err.actual, "sha256:current");
      assert.equal(err.tool, "edit");
      assert.match(err.message, /STALE_BASE/);
      return true;
    }
  );
});

test("notifyMutation invalidates observations carrying the file stamp and bumps the graph version", () => {
  const graph = new GraphVersion();
  const mutations: string[] = [];
  const ledger = new Ledger({ graphVersion: graph, onMutation: (file) => mutations.push(file) });
  const read = ledger.recordRead("a.py", "sha256:old");
  const other = ledger.recordRead("b.py", "sha256:bbb");

  const report = ledger.notifyMutation("a.py", "sha256:new");

  assert.equal(report.newStamp, "sha256:new");
  assert.equal(report.graphVersion, 1);
  assert.deepEqual(report.invalidated, [read.id]);
  assert.deepEqual(mutations, ["a.py"]);
  assert.equal(ledger.latestRead("a.py"), undefined);
  assert.equal(ledger.latestRead("b.py")?.id, other.id);
});

test("dedup returns the read observation only while its stamp is current", () => {
  const ledger = new Ledger();
  const read = ledger.recordRead("a.py", "sha256:aaa");
  assert.equal(ledger.dedup("a.py", "sha256:aaa")?.id, read.id);
  assert.equal(ledger.dedup("a.py", "sha256:zzz"), undefined);
});

test("knowledgeState returns exactly the valid set after a read/edit sequence", () => {
  const ledger = new Ledger();
  const readA = ledger.recordRead("a.py", "sha256:aaa");
  const readC = ledger.recordRead("c.py", "sha256:ccc");
  ledger.recordAnswer({
    id: "obs_100",
    file: "a.py",
    symbol: "Sym:a.foo",
    stamps: { [fileStampKey("a.py")]: "sha256:aaa", [fileStampKey("b.py")]: "sha256:bbb", graph: "ver:0" },
  });

  let valid = ledger.knowledgeState().map((o) => o.id).sort();
  assert.deepEqual(valid, ["obs_100", readA.id, readC.id].sort());

  ledger.notifyMutation("a.py", "sha256:new");

  valid = ledger.knowledgeState().map((o) => o.id);
  assert.deepEqual(valid, [readC.id]);
});

test("an observation carrying the graph stamp is invalidated by any project mutation", () => {
  const ledger = new Ledger();
  ledger.recordAnswer({
    id: "obs_200",
    file: "suite",
    stamps: { graph: "ver:0" },
  });
  assert.deepEqual(ledger.knowledgeState().map((o) => o.id), ["obs_200"]);
  ledger.notifyMutation("unrelated.py", "sha256:new");
  assert.deepEqual(ledger.knowledgeState(), []);
});

test("reset clears all ledger state", () => {
  const ledger = new Ledger();
  ledger.recordRead("a.py", "sha256:aaa");
  ledger.reset();
  assert.equal(ledger.latestRead("a.py"), undefined);
  assert.deepEqual(ledger.knowledgeState(), []);
});
