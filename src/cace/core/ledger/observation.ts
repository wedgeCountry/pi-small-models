export type ObservationIntent = "pre-edit" | "explore" | "verify";

export interface Observation {
  id: string;
  file: string;
  range?: [number, number];
  symbol?: string;
  intent?: ObservationIntent;
  answerRef?: string;
  stamps: Record<string, string>;
}

export function fileStampKey(file: string): string {
  return `file:${file}`;
}

export const GRAPH_STAMP_KEY = "graph";
