import type { ParseOutput } from "../parser/port.ts";

export interface SymbolEntry {
  id: string;
  module: string;
  qualname: string;
  kind: string;
  startLine: number;
  endLine: number;
}

export function symId(module: string, qualname: string): string {
  return `Sym:${module}.${qualname}`;
}

export class SymbolTable {
  private byId = new Map<string, SymbolEntry>();
  private byModule = new Map<string, Set<string>>();

  buildFromParse(module: string, parsed: ParseOutput): SymbolEntry[] {
    const old = this.byModule.get(module);
    if (old) for (const id of old) this.byId.delete(id);
    const entries: SymbolEntry[] = parsed.symbols.map((s) => ({
      id: symId(module, s.qualname),
      module,
      qualname: s.qualname,
      kind: s.kind,
      startLine: s.line,
      endLine: s.endLine,
    }));
    const ids = new Set(entries.map((e) => e.id));
    for (const entry of entries) this.byId.set(entry.id, entry);
    this.byModule.set(module, ids);
    return entries;
  }

  get(id: string): SymbolEntry | undefined {
    return this.byId.get(id);
  }

  inModule(module: string): SymbolEntry[] {
    const ids = this.byModule.get(module);
    if (!ids) return [];
    return [...ids].map((id) => this.byId.get(id)!).filter((e) => e !== undefined);
  }

  ids(): string[] {
    return [...this.byId.keys()];
  }
}
