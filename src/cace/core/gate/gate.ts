import * as fs from "node:fs/promises";
import { Ledger, type MutationReport } from "../ledger/ledger.ts";
import { UndoJournal } from "../journal/undo.ts";
import { stampFile } from "../stamps/hashStore.ts";
import type { Delta } from "../delta/diff.ts";

export interface GateOptions {
  ledger?: Ledger;
  journal?: UndoJournal;
}

export interface GateMutationOptions {
  previousContent?: string;
}

export interface CommitMutationOptions {
  delta?: Delta;
}

export class MutationGate {
  readonly ledger: Ledger;
  readonly journal: UndoJournal;

  constructor(opts: GateOptions = {}) {
    this.ledger = opts.ledger ?? new Ledger();
    this.journal = opts.journal ?? new UndoJournal();
  }

  async gateMutation(file: string, tool: string, opts: GateMutationOptions = {}): Promise<void> {
    let previousContent = opts.previousContent;
    if (previousContent === undefined) {
      previousContent = await fs.readFile(file, "utf8").catch(() => undefined);
    }
    if (previousContent !== undefined) this.journal.snapshot(file, previousContent);
    const currentStamp = await stampFile(file).catch(() => undefined);
    if (currentStamp !== undefined) this.ledger.assertFresh(file, currentStamp, tool);
  }

  async commitMutation(file: string, tool: string, opts: CommitMutationOptions = {}): Promise<MutationReport> {
    const newStamp = await stampFile(file);
    return this.ledger.notifyMutation(file, newStamp);
  }
}

export const defaultGate = new MutationGate();

export async function gateMutation(file: string, tool: string, opts?: GateMutationOptions): Promise<void> {
  return defaultGate.gateMutation(file, tool, opts);
}

export async function commitMutation(file: string, tool: string, opts?: CommitMutationOptions): Promise<MutationReport> {
  return defaultGate.commitMutation(file, tool, opts);
}
