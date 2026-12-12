import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ParsedImport } from "../parser/port.ts";

export function moduleNameFor(root: string, filePath: string): string {
  const rel = path.relative(root, filePath).split(path.sep).join("/");
  let noExt = rel.replace(/\.pyi?$/, "");
  if (noExt.endsWith("/__init__")) noExt = noExt.slice(0, -"/__init__".length);
  return noExt.split("/").join(".");
}

async function moduleExists(root: string, module: string): Promise<boolean> {
  if (module === "") return false;
  const base = path.join(root, ...module.split("."));
  for (const candidate of [`${base}.py`, `${base}.pyi`, path.join(base, "__init__.py")]) {
    try {
      await fs.access(candidate);
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

export async function resolveImport(root: string, fromModule: string, imp: ParsedImport): Promise<string | undefined> {
  const candidates: string[] = [];
  if (imp.relative) {
    const parts = fromModule === "" ? [] : fromModule.split(".");
    const anchor = parts.slice(0, Math.max(0, parts.length - imp.level));
    const base = anchor.join(".");
    if (imp.module !== "") {
      candidates.push([base, ...imp.module.split(".")].filter(Boolean).join("."));
    } else {
      for (const name of imp.names) candidates.push([base, name].filter(Boolean).join("."));
      candidates.push(base);
    }
  } else {
    candidates.push(imp.module);
    const firstSegment = imp.module.split(".")[0]!;
    if (firstSegment !== imp.module) candidates.push(firstSegment);
  }
  for (const candidate of candidates) {
    if (candidate !== "" && (await moduleExists(root, candidate))) return candidate;
  }
  return undefined;
}

export class ImportGraph {
  private edges = new Map<string, Set<string>>();
  private importers = new Map<string, Set<string>>();

  setImports(module: string, imported: string[]): void {
    const previous = this.edges.get(module);
    if (previous) {
      for (const target of previous) this.importers.get(target)?.delete(module);
    }
    const next = new Set(imported);
    this.edges.set(module, next);
    for (const target of next) {
      if (!this.importers.has(target)) this.importers.set(target, new Set());
      this.importers.get(target)!.add(module);
    }
  }

  importedModules(module: string): string[] {
    return [...(this.edges.get(module) ?? [])];
  }

  importersOf(module: string): string[] {
    return [...(this.importers.get(module) ?? [])];
  }

  modules(): string[] {
    return [...this.edges.keys()];
  }
}
