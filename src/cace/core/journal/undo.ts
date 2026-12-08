import * as fs from "node:fs/promises";

export interface JournalEntry {
  id: string;
  file: string;
  content: string;
}

export const DEFAULT_JOURNAL_CAP = 200;

export class UndoJournal {
  private entries: JournalEntry[] = [];
  private counter = 0;
  private readonly cap: number;

  constructor(cap: number = DEFAULT_JOURNAL_CAP) {
    this.cap = cap;
  }

  snapshot(file: string, previousContent: string): string {
    this.counter += 1;
    const id = `jrn:${String(this.counter).padStart(4, "0")}`;
    this.entries.push({ id, file, content: previousContent });
    if (this.entries.length > this.cap) {
      this.entries.splice(0, this.entries.length - this.cap);
    }
    return id;
  }

  entriesFor(file: string): string[] {
    return this.entries.filter((e) => e.file === file).map((e) => e.id);
  }

  async restore(file: string): Promise<boolean> {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!;
      if (entry.file === file) {
        await fs.writeFile(file, entry.content, "utf8");
        this.entries.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  get size(): number {
    return this.entries.length;
  }
}
