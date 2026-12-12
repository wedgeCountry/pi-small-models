import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const WORKER_PY = path.join(path.dirname(fileURLToPath(import.meta.url)), "worker.py");

export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export interface BridgeCapabilities {
  python: string;
  executable: string;
  jedi: string | null;
  rope: string | null;
  engine: string;
}

export interface ParseSymbol {
  name: string;
  qualname: string;
  kind: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface ParseImport {
  module: string;
  names: string[];
  line: number;
  level: number;
  relative: boolean;
}

export interface ParseResult {
  symbols: ParseSymbol[];
  imports: ParseImport[];
  engine: string;
}

export class BridgeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "BridgeError";
    this.code = code;
  }
}

export interface BridgeWorkerOptions {
  root: string;
  interpreter?: string;
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (value: never) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class BridgeWorker {
  private child: ChildProcess | null = null;
  private nextId = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private restartsLeft = 1;
  private dead = false;
  private buffer = "";
  private capabilitiesCache: BridgeCapabilities | null = null;
  private readonly root: string;
  private readonly interpreter: string | undefined;
  private readonly requestTimeoutMs: number;

  constructor(opts: BridgeWorkerOptions) {
    this.root = opts.root;
    this.interpreter = opts.interpreter;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  static async resolveInterpreter(root: string): Promise<string | undefined> {
    const venv =
      process.platform === "win32"
        ? path.join(root, ".venv", "Scripts", "python.exe")
        : path.join(root, ".venv", "bin", "python");
    try {
      await fs.access(venv);
      return venv;
    } catch {
      return "python3";
    }
  }

  async capabilities(): Promise<BridgeCapabilities> {
    if (!this.capabilitiesCache) {
      this.capabilitiesCache = await this.request<BridgeCapabilities>("capabilities");
    }
    return this.capabilitiesCache;
  }

  parse(filePath: string): Promise<ParseResult> {
    return this.request<ParseResult>("parse", { path: filePath });
  }

  invalidate(filePath: string): void {
    if (!this.child || !this.child.stdin) return;
    this.child.stdin.write(JSON.stringify({ method: "invalidate", params: { path: filePath } }) + "\n");
  }

  request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.dead) return Promise.reject(new BridgeError("BRIDGE_DEAD", "bridge worker is dead"));
    if (!this.child) this.start();
    const id = ++this.nextId;
    const child = this.child!;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const err = new BridgeError("BRIDGE_TIMEOUT", `request "${method}" timed out after ${this.requestTimeoutMs}ms`);
        this.handleDead(err);
        reject(err);
      }, this.requestTimeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: never) => void,
        reject,
        timer,
      });
      child.stdin!.write(JSON.stringify({ id, method, params }) + "\n", (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          this.handleDead(new BridgeError("BRIDGE_DEAD", `failed to write to worker: ${err.message}`));
          reject(new BridgeError("BRIDGE_DEAD", `failed to write to worker: ${err.message}`));
        }
      });
    });
  }

  private start(): void {
    const interpreter = this.interpreter ?? "python3";
    const child = spawn(interpreter, ["-B", WORKER_PY], {
      cwd: this.root,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => this.handleData(chunk));
    child.on("error", (err) => this.handleDead(new BridgeError("BRIDGE_DEAD", err.message)));
    child.on("exit", (code) => {
      if (code !== 0 && code !== null) {
        this.handleDead(new BridgeError("BRIDGE_DEAD", `worker exited with code ${code}`));
      } else if (this.pending.size > 0) {
        this.handleDead(new BridgeError("BRIDGE_DEAD", "worker exited unexpectedly"));
      }
    });
    this.child = child;
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line) this.handleLine(line);
      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let msg: { id?: number; ok?: boolean; result?: unknown; error?: { code: string; message: string } };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id === undefined) return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.ok) {
      pending.resolve(msg.result as never);
    } else {
      const err = msg.error ?? { code: "INTERNAL", message: "unknown worker error" };
      pending.reject(new BridgeError(err.code, err.message));
    }
  }

  private handleDead(err: BridgeError): void {
    if (this.dead) return;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    if (this.restartsLeft > 0) {
      this.restartsLeft -= 1;
      this.child?.kill();
      this.child = null;
      this.buffer = "";
      return;
    }
    this.dead = true;
    this.child?.kill();
    this.child = null;
  }

  async close(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.dead = true;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) {
      clearTimeout(p.timer);
      p.reject(new BridgeError("BRIDGE_DEAD", "worker closed"));
    }
    if (child) {
      child.stdin!.end();
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(() => {
          child.kill();
          resolve();
        }, 1000).unref();
      });
    }
  }
}
