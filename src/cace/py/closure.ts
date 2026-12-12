import type { ImportGraph } from "./imports/graph.ts";

export function transitiveImporters(graph: ImportGraph, module: string): Set<string> {
  const seen = new Set<string>();
  const stack = [module];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const importer of graph.importersOf(current)) {
      if (!seen.has(importer)) {
        seen.add(importer);
        stack.push(importer);
      }
    }
  }
  seen.delete(module);
  return seen;
}

export function answerModules(definitionModule: string, referencedModules: Iterable<string>): Set<string> {
  return new Set([definitionModule, ...referencedModules]);
}
