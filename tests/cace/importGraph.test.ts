import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { ImportGraph, moduleNameFor, resolveImport } from "../../src/cace/py/imports/graph.ts";
import { makeFixture, cleanupFixture } from "../fixtures.ts";

test("moduleNameFor maps file paths to dotted module names", async (t) => {
  const dir = await makeFixture({});
  t.after(() => cleanupFixture(dir));
  assert.equal(moduleNameFor(dir, path.join(dir, "pkg", "mod.py")), "pkg.mod");
  assert.equal(moduleNameFor(dir, path.join(dir, "pkg", "__init__.py")), "pkg");
  assert.equal(moduleNameFor(dir, path.join(dir, "mod.pyi")), "mod");
  assert.equal(moduleNameFor(dir, path.join(dir, "top.py")), "top");
});

test("resolveImport resolves absolute and relative imports against the project root", async (t) => {
  const dir = await makeFixture({
    "pkg/__init__.py": "",
    "pkg/auth.py": "",
    "pkg/billing.py": "",
    "app.py": "",
  });
  t.after(() => cleanupFixture(dir));

  assert.equal(
    await resolveImport(dir, "pkg.billing", { module: "pkg.auth", names: ["auth"], line: 1, level: 0, relative: false }),
    "pkg.auth"
  );
  assert.equal(
    await resolveImport(dir, "pkg.billing", { module: "auth", names: ["auth"], line: 1, level: 1, relative: true }),
    "pkg.auth"
  );
  assert.equal(
    await resolveImport(dir, "pkg.billing", { module: "", names: ["app"], line: 1, level: 2, relative: true }),
    "app"
  );
  assert.equal(
    await resolveImport(dir, "app", { module: "does.not.exist", names: [], line: 1, level: 0, relative: false }),
    undefined
  );
});

test("ImportGraph tracks edges and reverse importers, and re-setting a module replaces its old edges", () => {
  const graph = new ImportGraph();
  graph.setImports("pkg.billing", ["pkg.auth"]);
  graph.setImports("app", ["pkg.billing", "pkg.auth"]);

  assert.deepEqual(graph.importedModules("app").sort(), ["pkg.auth", "pkg.billing"]);
  assert.deepEqual(graph.importersOf("pkg.auth").sort(), ["app", "pkg.billing"]);
  assert.deepEqual(graph.importersOf("pkg.billing"), ["app"]);

  graph.setImports("pkg.billing", []);
  assert.deepEqual(graph.importersOf("pkg.auth"), ["app"]);
  assert.deepEqual(graph.importedModules("pkg.billing"), []);
});
