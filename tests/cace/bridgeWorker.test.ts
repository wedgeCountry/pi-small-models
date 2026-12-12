import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { BridgeError, BridgeWorker } from "../../src/cace/py/bridge/worker.ts";
import { makeFixture, cleanupFixture } from "../fixtures.ts";

const hasPython = spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;
const skipOpts = { skip: !hasPython };

test("capabilities handshake reports the venv-ast engine and interpreter", skipOpts, async (t) => {
  const dir = await makeFixture({ "a.py": "x = 1\n" });
  t.after(() => cleanupFixture(dir));
  const worker = new BridgeWorker({ root: dir });
  t.after(() => worker.close());
  const caps = await worker.capabilities();
  assert.equal(caps.engine, "venv-ast");
  assert.match(caps.python, /^\d+\.\d+\.\d+$/);
  assert.ok(caps.executable.length > 0);
});

test("parse returns symbols and imports with exact spans", skipOpts, async (t) => {
  const dir = await makeFixture({
    "pkg/mod.py": [
      "import os",
      "from typing import List",
      "",
      "class Parser:",
      "    def parse(self, src):",
      "        return src",
      "",
      "def helper():",
      "    pass",
      "",
    ].join("\n"),
  });
  t.after(() => cleanupFixture(dir));
  const worker = new BridgeWorker({ root: dir });
  t.after(() => worker.close());

  const result = await worker.parse(path.join(dir, "pkg", "mod.py"));
  assert.equal(result.engine, "venv-ast");

  const byQual = new Map(result.symbols.map((s) => [s.qualname, s]));
  assert.equal(byQual.get("Parser")?.kind, "class");
  assert.equal(byQual.get("Parser.parse")?.kind, "function");
  assert.equal(byQual.get("Parser.parse")?.line, 5);
  assert.equal(byQual.get("helper")?.kind, "function");

  const modules = result.imports.map((i) => i.module);
  assert.ok(modules.includes("os"));
  assert.ok(modules.includes("typing"));
  assert.equal(result.imports.find((i) => i.module === "typing")?.relative, false);
});

test("parse of a relative import marks it relative", skipOpts, async (t) => {
  const dir = await makeFixture({ "pkg/__init__.py": "", "pkg/sibling.py": "from . import other\n" });
  t.after(() => cleanupFixture(dir));
  const worker = new BridgeWorker({ root: dir });
  t.after(() => worker.close());
  const result = await worker.parse(path.join(dir, "pkg", "sibling.py"));
  assert.equal(result.imports[0]?.relative, true);
  assert.equal(result.imports[0]?.level, 1);
});

test("parse of a syntax-error file fails with PARSE_ERROR and line data", skipOpts, async (t) => {
  const dir = await makeFixture({ "bad.py": "def broken(:\n" });
  t.after(() => cleanupFixture(dir));
  const worker = new BridgeWorker({ root: dir });
  t.after(() => worker.close());
  await assert.rejects(() => worker.parse(path.join(dir, "bad.py")), (err: unknown) => {
    assert.ok(err instanceof BridgeError);
    assert.equal(err.code, "PARSE_ERROR");
    assert.match(err.message, /line 1|expected|invalid/i);
    return true;
  });
});

test("parse of a missing file fails with FILE_NOT_FOUND", skipOpts, async (t) => {
  const dir = await makeFixture({});
  t.after(() => cleanupFixture(dir));
  const worker = new BridgeWorker({ root: dir });
  t.after(() => worker.close());
  await assert.rejects(() => worker.parse(path.join(dir, "missing.py")), (err: unknown) => {
    assert.ok(err instanceof BridgeError);
    assert.equal(err.code, "FILE_NOT_FOUND");
    return true;
  });
});
