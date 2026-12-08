import { BridgeWorker, type ParseResult } from "../bridge/worker.ts";
import type { ParseOutput, PythonParser } from "./port.ts";

export class VenvBridgeParser implements PythonParser {
  private readonly worker: BridgeWorker;

  constructor(worker: BridgeWorker) {
    this.worker = worker;
  }

  async parse(filePath: string): Promise<ParseOutput> {
    const result: ParseResult = await this.worker.parse(filePath);
    return { symbols: result.symbols, imports: result.imports, engine: result.engine };
  }
}
