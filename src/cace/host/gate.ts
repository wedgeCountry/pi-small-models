import {
  StaleBaseError,
  clearStampCache,
  defaultGate,
  routeFile,
  stampFile,
  type MutationReport,
} from "../core/index.ts";
import { toolError } from "../../backend/formatError.ts";

let enabled = false;

export function setCaceGateEnabled(value: boolean): void {
  enabled = value;
}

export function caceGateEnabled(): boolean {
  return enabled;
}

export function isGatedTarget(target: string): boolean {
  if (!enabled) return false;
  return routeFile(target)?.name === "python";
}

export async function recordReadObservation(filePath: string): Promise<void> {
  const stamp = await stampFile(filePath).catch(() => undefined);
  if (stamp !== undefined) defaultGate.ledger.recordRead(filePath, stamp, "pre-edit");
}

export async function gateForMutation(
  filePath: string,
  tool: string,
  opts: { previousContent?: string } = {},
): Promise<void> {
  try {
    await defaultGate.gateMutation(filePath, tool, opts);
  } catch (err) {
    if (err instanceof StaleBaseError) throw toolError(tool, err.message, { path: filePath });
    throw err;
  }
}

export async function commitForMutation(filePath: string, tool: string): Promise<MutationReport> {
  return defaultGate.commitMutation(filePath, tool);
}

export function resetCaceSession(): void {
  defaultGate.ledger.reset();
  clearStampCache();
}
