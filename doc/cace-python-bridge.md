# cace Python Bridge — design note (planning)

Companion to `doc/cace-implementation-plan.md`. Records the reasoning behind the bridge decision from the December 2026 design session. Implementation lands in the plan phases referenced below.

## 1. What the bridge is

A Python project under work has a local `.venv`. That guarantees a real CPython interpreter, whose stdlib `ast` is the ground-truth parser for the exact grammar the project runs (exact spans, unambiguous syntax errors), plus a package environment where jedi and rope can live. cace-py spawns that interpreter as a **persistent subprocess worker** (`.venv/bin/python` first, `Scripts/python.exe` on Windows, system `python3` last), speaking line-delimited JSON over stdio. It is the primary adapter of the `PythonParser` port. The chain: venv interpreter bridge → tree-sitter (optional dependency) → regex-light. Every answer carries the engine that produced it; degradation is reported, never silent.

## 2. Why the bridge, not a tool server

The two differ in one fundamental thing: **who consumes the output.** A bridge feeds cace's machinery out of context: spans feed the symbol table, imports feed the closure, jedi results feed resolve answers, and the model only sees compact stamped results. A tool server (local MCP server) feeds the model's context window directly, with the agent orchestrating the calls.

1. **Ledger coverage.** Bridge answers flow through cace-py and are stamped as observations; a later edit invalidates them. Tool results the agent calls directly bypass the ledger: the gate has no idea those references were read, so stale-base protection does not cover them. An unstamped analysis answer is a precision hole in the machinery this project exists to build.
2. **Context size.** cace compresses analysis into stamped pointers; raw parse/usages output in the context window works against that goal, especially for the small models pi-small-models serves.
3. **Orchestration reliability.** Multi-step tool flows (preview, apply, verify) orchestrated by small models are a known failure mode; machinery is not.
4. **Critical path.** P1 needs exact spans regardless; the bridge is on the critical path, a tool server is not.

A local MCP tool server remains a possible later consumer of the same worker core, for agents without cace. It is parked, not scheduled.

## 3. Why the core logic stays in TypeScript

The worker carries **data, not decisions**. Python is a stateless analysis service; TypeScript owns the import graph, closure, symbol table, Sym ids, relocation, and classification aggregation.

1. **Single source of truth.** Stamps and the ledger are TypeScript. The closure, symbol table, and relocation are derived state whose only consumer is the ledger; they live next to their consumer. Logic in the worker would create two derived states with different invalidation rules across a process boundary — the disagreement class cace exists to eliminate.
2. **The fallback chain forces TS logic anyway.** tree-sitter and regex-light are TS adapters. With TS logic, all three adapters feed one engine; with Python logic, the fallbacks would need a second implementation of the same invalidation rules in TS. Two implementations in two languages is a precision risk with no upside.
3. **Hot path.** Relocation runs inside every gated mutation. That must be an in-process call, not a subprocess round trip with its own timeout semantics.
4. **One-language testing.** Closure and relocation tests run in TS against fixture adapter outputs, no Python in CI; bridge tests are capability-gated.

What stays in Python, honestly bounded: parsing (ground truth, C-accelerated), byte-to-character column conversion (the worker holds the source), jedi reference search, rope rename preview. Worker caches are mtime-keyed and disposable; they are never authority. TS receives character-space spans only.

## 4. Worker protocol

One JSON request per line on stdin, one JSON response per line on stdout; notifications omit the id and produce no response. Errors are structured (`PARSE_ERROR` with line data, `CAPABILITY_MISSING`, `BRIDGE_TIMEOUT`, `BRIDGE_DEAD`, `FILE_NOT_FOUND`, `INVALID_PARAMS`, `INTERNAL`), never stack traces.

| Method | Params | Result |
|---|---|---|
| `capabilities` (handshake) | — | python version, executable, jedi/rope versions or null |
| `parse` | `{ path }` | symbols + imports with spans; `PARSE_ERROR` on syntax errors |
| `usages` | `{ root, symbol, engine? }` | classified matches; jedi when present, else ast walk; unparseable files listed and skipped |
| `rename_preview` | `{ root, file, line, colChars, newName }` | per-file new contents (rope) + description; never applies |
| `invalidate` | `{ path }` | notification: drop cached parse state |

`rename_apply` does not exist by design: the one-write-door lives in cace-core; the host applies previews through `gateMutation`/`commitMutation`.

## 5. Engine bootstrap

Prompt the user; install only after confirmation. jedi/rope missing at handshake → the host offers to install them into the project venv; on confirmation, pip installs into the venv interpreter, then re-handshake. Never a non-venv interpreter; never silent. Consent is a user action in the host UI, not something a model triggers. Offline or failed installs are reported; analysis continues on the stdlib ast engine, labeled.

## 6. Operational rules

Persistent worker started lazily; per-request timeout (~10s); one restart budget, then `BRIDGE_DEAD` and the adapter chain falls back. Spawned with the project root as cwd and `-B` (no bytecode writes). stdio only, nothing listening. File access through the bridge is still file access: the host applies the same sandbox/permission gate to bridge paths as to its own read tools. No Python code is ever generated from user input: parameters cross as JSON values, never interpolated.

## 7. Plan impact

- §3.0 adapter chain revised: bridge primary, tree-sitter fallback, regex-light last.
- cace-py layout gains `bridge/worker.ts` (Node-side client) and `bridge/worker.py` (worker core); parser adapters become `venvBridge`, `treeSitter`, `fallback`.
- P1 acceptance extends to the bridge path; P4 becomes the concrete engine upgrade path (jedi/rope after confirmation, ~1 week, after P3). A tool server is not scheduled.
