import { test } from "node:test";
import assert from "node:assert/strict";
import { ImportGraph } from "../../src/cace/py/imports/graph.ts";
import { answerModules, transitiveImporters } from "../../src/cace/py/closure.ts";

function fixtureGraph(): ImportGraph {
  const graph = new ImportGraph();
  graph.setImports("pkg.auth", []);
  graph.setImports("pkg.billing", ["pkg.auth"]);
  graph.setImports("app", ["pkg.billing"]);
  graph.setImports("unrelated", []);
  return graph;
}

test("transitiveImporters returns the full reverse-import closure without the module itself", () => {
  const graph = fixtureGraph();
  assert.deepEqual([...transitiveImporters(graph, "pkg.auth")].sort(), ["app", "pkg.billing"]);
  assert.deepEqual([...transitiveImporters(graph, "pkg.billing")], ["app"]);
  assert.deepEqual([...transitiveImporters(graph, "app")], []);
});

test("answerModules unions the definition module with the referenced import-site modules", () => {
  assert.deepEqual([...answerModules("pkg.auth", ["pkg.billing", "app"])].sort(), ["app", "pkg.auth", "pkg.billing"]);
});
