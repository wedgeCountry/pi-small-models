import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { clearStampCache, stampBytes, stampFile, type Hasher } from "../../src/cace/core/stamps/hashStore.ts";
import { makeFixture, cleanupFixture } from "../fixtures.ts";

test("stampBytes is deterministic and uses the sha256:<hex> format", () => {
  const stamp = stampBytes("hello\n");
  assert.match(stamp, /^sha256:[0-9a-f]{64}$/);
  assert.equal(stamp, stampBytes("hello\n"));
  assert.notEqual(stamp, stampBytes("hello\r\n"));
});

test("stampFile detects a mutation between two snapshots", async (t) => {
  const dir = await makeFixture({ "a.py": "x = 1\n" });
  t.after(() => cleanupFixture(dir));
  clearStampCache();
  const file = path.join(dir, "a.py");
  const before = await stampFile(file);
  await fs.writeFile(file, "x = 2\n", "utf8");
  const after = await stampFile(file);
  assert.notEqual(before, after);
});

test("identical content rewritten with a new mtime is recognized as unchanged", async (t) => {
  const dir = await makeFixture({ "a.py": "x = 1\n" });
  t.after(() => cleanupFixture(dir));
  clearStampCache();
  const file = path.join(dir, "a.py");
  const before = await stampFile(file);
  const future = new Date(Date.now() + 60_000);
  await fs.writeFile(file, "x = 1\n", "utf8");
  await fs.utimes(file, future, future);
  const after = await stampFile(file);
  assert.equal(before, after);
});

test("pluggable hasher is used for stamping", async (t) => {
  const dir = await makeFixture({ "a.py": "x = 1\n" });
  t.after(() => cleanupFixture(dir));
  clearStampCache();
  const file = path.join(dir, "a.py");
  const fake: Hasher = { hash: (content) => `len:${content.length}` };
  const stamp = await stampFile(file, fake);
  assert.equal(stamp, "sha256:len:6");
});
