import { test } from "node:test";
import assert from "node:assert/strict";
import { SymbolTable, symId } from "../../src/cace/py/symbols/symbolTable.ts";
import type { ParseOutput } from "../../src/cace/py/parser/port.ts";

const parse: ParseOutput = {
  engine: "venv-ast",
  symbols: [
    { name: "Parser", qualname: "Parser", kind: "class", line: 3, col: 0, endLine: 8, endCol: 15 },
    { name: "parse", qualname: "Parser.parse", kind: "function", line: 4, col: 4, endLine: 6, endCol: 8 },
  ],
  imports: [],
};

test("buildFromParse mints Sym:<module>.<qualname> ids with line ranges", () => {
  const table = new SymbolTable();
  const entries = table.buildFromParse("pkg.mod", parse);
  assert.equal(entries.length, 2);
  assert.equal(table.get(symId("pkg.mod", "Parser.parse"))?.kind, "function");
  assert.equal(table.get(symId("pkg.mod", "Parser.parse"))?.startLine, 4);
  assert.deepEqual(table.inModule("pkg.mod").map((e) => e.id).sort(), [
    symId("pkg.mod", "Parser"),
    symId("pkg.mod", "Parser.parse"),
  ]);
});

test("re-building a module after an edit replaces its old symbol ids", () => {
  const table = new SymbolTable();
  table.buildFromParse("pkg.mod", parse);
  const renamed: ParseOutput = {
    engine: "venv-ast",
    symbols: [{ name: "parse_stream", qualname: "Parser.parse_stream", kind: "function", line: 4, col: 4, endLine: 6, endCol: 8 }],
    imports: [],
  };
  table.buildFromParse("pkg.mod", renamed);
  assert.equal(table.get(symId("pkg.mod", "Parser.parse")), undefined);
  assert.equal(table.get(symId("pkg.mod", "Parser.parse_stream"))?.kind, "function");
  assert.deepEqual(table.inModule("pkg.mod").map((e) => e.id), [symId("pkg.mod", "Parser.parse_stream")]);
});
