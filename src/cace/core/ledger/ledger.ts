import { GraphVersion } from "../stamps/graphVersion.ts";
import { fileStampKey, GRAPH_STAMP_KEY, type Observation, type ObservationIntent } from "./observation.ts";

export class StaleBaseError extends Error {
  readonly file: string;
  readonly expected: string;
  readonly actual: string;
  readonly tool: string;

  constructor(file: string, expected: string, actual: string, tool: string) {
    super(
      `STALE_BASE: "${file}" changed since the last read (expected stamp ${expected}, current ${actual}). ` +
        `Read the file again before editing.`
    );
    this.name = "StaleBaseError";
    this.file = file;
    this.expected = expected;
    this.actual = actual;
    this.tool = tool;
  }
}

export interface MutationReport {
  file: string;
  newStamp: string;
  graphVersion: number;
  invalidated: string[];
}

export interface LedgerOptions {
  graphVersion?: GraphVersion;
  onMutation?: (file: string, report: MutationReport) => void;
}

export class Ledger {
  private observations = new Map<string, Observation>();
  private readObservations = new Map<string, string>();
  private currentStamps = new Map<string, string>();
  private counter = 0;
  private readonly graphVersion: GraphVersion;
  private readonly onMutation?: (file: string, report: MutationReport) => void;

  constructor(opts: LedgerOptions = {}) {
    this.graphVersion = opts.graphVersion ?? new GraphVersion();
    this.onMutation = opts.onMutation;
  }

  private nextId(): string {
    this.counter += 1;
    return `obs_${String(this.counter).padStart(3, "0")}`;
  }

  recordRead(file: string, stamp: string, intent: ObservationIntent = "pre-edit"): Observation {
    const obs: Observation = {
      id: this.nextId(),
      file,
      intent,
      stamps: { [fileStampKey(file)]: stamp },
    };
    this.observations.set(obs.id, obs);
    this.readObservations.set(file, obs.id);
    this.currentStamps.set(fileStampKey(file), stamp);
    return obs;
  }

  recordAnswer(obs: Observation): void {
    this.observations.set(obs.id, obs);
    for (const [key, stamp] of Object.entries(obs.stamps)) {
      if (key.startsWith("file:")) this.currentStamps.set(key, stamp);
    }
  }

  latestRead(file: string): Observation | undefined {
    const id = this.readObservations.get(file);
    return id === undefined ? undefined : this.observations.get(id);
  }

  assertFresh(file: string, currentStamp: string, tool: string): void {
    const read = this.latestRead(file);
    if (!read) return;
    const expected = read.stamps[fileStampKey(file)];
    if (expected !== undefined && expected !== currentStamp) {
      throw new StaleBaseError(file, expected, currentStamp, tool);
    }
  }

  notifyMutation(file: string, newStamp: string): MutationReport {
    const key = fileStampKey(file);
    const invalidated: string[] = [];
    for (const [id, obs] of this.observations) {
      if (key in obs.stamps) {
        invalidated.push(id);
        this.observations.delete(id);
      }
    }
    for (const [f, id] of this.readObservations) {
      if (invalidated.includes(id)) this.readObservations.delete(f);
    }
    this.currentStamps.set(key, newStamp);
    const graphVersion = this.graphVersion.bump();
    const report: MutationReport = { file, newStamp, graphVersion, invalidated };
    this.onMutation?.(file, report);
    return report;
  }

  dedup(file: string, currentStamp: string): Observation | undefined {
    const read = this.latestRead(file);
    if (read && read.stamps[fileStampKey(file)] === currentStamp) return read;
    return undefined;
  }

  knowledgeState(): Observation[] {
    const valid: Observation[] = [];
    for (const obs of this.observations.values()) {
      if (this.isValid(obs)) valid.push(obs);
    }
    return valid;
  }

  private isValid(obs: Observation): boolean {
    for (const [key, stamp] of Object.entries(obs.stamps)) {
      if (key === GRAPH_STAMP_KEY) {
        if (stamp !== this.graphVersion.stamp()) return false;
      } else {
        const current = this.currentStamps.get(key);
        if (current === undefined || current !== stamp) return false;
      }
    }
    return true;
  }

  reset(): void {
    this.observations.clear();
    this.readObservations.clear();
    this.currentStamps.clear();
    this.counter = 0;
  }
}
