# cace Implementation Plan — cace-core and cace-py

Build plan for the two cace libraries and the host integration that consumes them. Companion to `doc/cace-spec.md`, which defines the data model, tool contracts, and invariants; this plan says how they become packages.

Decision this plan implements: cace is **not** a fork or extension of pi-small-models. It ships as two standalone libraries. pi-small-models routes its mutating tools through them (read records observations, edit/write/insert pass the CAS gate), and future hosts (pi-manage-context for the digest; other agents entirely) consume the same libraries.

## 1. Package boundaries

| Capability | cace-core | cace-py | Host (pi-small-models) |
|---|---|---|---|
| Content hashes, stamps, graph version | ✓ | | |
| Observation ledger, validity, dedup | ✓ | | |
| CAS gate (`STALE_BASE`) | ✓ | | |
| Undo journal (ring) | ✓ | | |
| Router / profile registry | ✓ (registry) | ✓ (profile) | registers profiles, wires tools |
| Micro-delta computation | ✓ | | renders into notifications |
| Eviction + digest data model | ✓ (model) | | pi-manage-context renders |
| Import graph, reverse closure | | ✓ | |
| Symbol table, `Sym:` ids | | ✓ | |
| Region relocation, rename succession | | ✓ | |
| `resolve` reference classification | | ✓ | tool schema + registration |
| `check` (pyright) adapter | | ✓ (optional) | tool schema + registration |
| Python bridge worker (venv interpreter, jedi/rope gate) | | ✓ (worker core) | resolves interpreter; prompts for engine install |
| Tool schemas, sandbox, caps | | | ✓ |

Rules:

- cace-core has **zero runtime dependencies** beyond the Node standard library. It knows nothing about Python, imports, or any language.
- cace-py depends only on cace-core. Parsing rides the adapter chain (§3.0, `doc/cace-python-bridge.md`): venv interpreter bridge (primary; needs only a `.venv`, no npm dependency) → tree-sitter (optional dependency) → regex-light. jedi/rope ride the same worker as capability-gated engines, installed only after user confirmation; every answer reports the engine that produced it.
- Neither library registers Pi tools itself. Tool surface stays a host decision (micro-tools for small models; merged tools for large ones).

## 2. cace-core

### 2.1 Repository layout

```
cace-core/
  package.json          # name cace-core, type module, node >= 22, MIT
  tsconfig.json         # strict, NodeNext
  src/
    stamps/hashStore.ts        # content stamps, pluggable hasher, mtime pre-filter
    stamps/graphVersion.ts     # monotonic project version counter
    ledger/observation.ts      # Observation record type + stamp types
    ledger/ledger.ts           # session ledger (record, assertFresh, notifyMutation, dedup, knowledgeState)
    gate/gate.ts               # gateMutation / commitMutation facade
    journal/undo.ts            # ring-buffer undo journal
    router/profile.ts          # Profile interface
    router/router.ts           # extension -> profile registry, routeFile
    delta/diff.ts              # micro-delta (+x/-y, line ranges)
    delta/render.ts             # notification fragment builder
    index.ts                   # public API re-exports
  tests/
    fixtures.ts                # temp-dir fixture helper (same pattern as pi-small-models)
    hashStore.test.ts
    ledger.test.ts
    gate.test.ts
    journal.test.ts
    router.test.ts
    delta.test.ts
```

### 2.2 Module contracts

`stamps/hashStore.ts`

```ts
export interface Hasher { hash(content: string): string }        // swappable; default SHA-256, 32-byte truncated hex
export const defaultHasher: Hasher;
export async function stampFile(filePath: string, hasher?: Hasher): Promise<string>;   // "sha256:<hex>"
export async function stampBytes(content: string, hasher?: Hasher): string;
// mtime pre-filter: cached {mtimeMs, stamp}; re-hash only when mtime changed. Hashes are the authority.
```

`stamps/graphVersion.ts`

```ts
export class GraphVersion {
  bump(): number; get current(): number;
}
```

`ledger/observation.ts` — the record type from spec §3.2: `{ id, file, range?, symbol?, intent?, answerRef?, stamps }`. Ledger stores metadata only, never content.

`ledger/ledger.ts`

```ts
export class Ledger {
  recordRead(file: string, stamp: string): void;            // latest read observation per file
  recordAnswer(obs: Observation): void;                     // multi-file answers (resolve later)
  latestRead(file: string): Observation | undefined;
  assertFresh(file: string, currentStamp: string, tool: string): void;  // throws StaleBaseError iff a read observation exists and mismatches
  notifyMutation(file: string, newStamp: string): MutationReport;       // invalidate superseded observations, re-stamp, graph bump via profile hook
  dedup(file: string, currentStamp: string): Observation | undefined;   // valid observation => pointer instead of re-reading
  knowledgeState(): Observation[];             // exactly the valid set, computed
  reset(): void;                               // test/session hygiene
}
export class StaleBaseError extends Error { file: string; expected: string; actual: string; }
```

v1 keeps **one read observation per file** (the latest), matching Claude Code's `readFileState`. Multi-observation support (regions) arrives with region stamps; the API shape above already accommodates it via `recordAnswer`.

`gate/gate.ts` — the facade every mutating tool calls:

```ts
export async function gateMutation(file: string, tool: string, opts?: { previousContent?: string }): Promise<void>;
//   journal.snapshot(file, previousContent ?? await readFile)   // if file exists
//   ledger.assertFresh(file, await stampFile(file), tool)       // fail closed on stale read
export async function commitMutation(file: string, tool: string, opts?: { delta?: Delta }): Promise<MutationReport>;
//   ledger.notifyMutation (invalidation + re-stamp + graph bump + profile onMutation hook)
```

`journal/undo.ts`

```ts
export class UndoJournal {
  snapshot(file: string, previousContent: string): string;    // returns journal entry id "jrn:0031"
  restore(file: string): Promise<boolean>;                    // reverse-apply the newest snapshot for the file
  entriesFor(file: string): string[];
  // ring buffer, default cap 200 entries; explicit flush points later
}
```

v1 stores whole previous contents (byte-exact restore, simple); patch-based reverse entries are a size optimization behind the same API.

`router/router.ts`

```ts
export interface Profile {
  name: string;
  extensions: string[];                          // [".py"]
  onMutation?(file: string): void;               // e.g. python profile bumps graph internals
}
export function registerProfile(p: Profile): void;
export function routeFile(file: string): Profile | undefined;   // extension map; undefined = generic path
```

`delta/diff.ts` — `computeDelta(before, after) -> { plus, minus, lineRanges }` on LF-normalized views; `render.ts` builds the notification fragment (`"pkg/mod.py +12/-9 lines 40-58"`).

### 2.3 Error contract

`StaleBaseError` renders as a tool error in the host's unified format:

```
edit error: STALE_BASE — "pkg/mod.py" changed since your last read (expected stamp sha256:9f2a…, current sha256:77c1…). Read the file again before editing.
```

Never best-effort-apply. When no read observation exists, v1 proceeds (non-strict); strict read-before-edit is a host config flag once the ledger proves itself.

### 2.4 Phases

**C0 — bootstrap (1 week).** Repo, tsconfig, node:test + tsx runner, GitHub Actions workflow mirroring pi-small-models (`npm ci && npm test`), fixtures helper. *Acceptance: CI green on an empty test.*

**C1 — stamps (1 week).** hashStore + graphVersion + tests. *Acceptance: mutation between snapshots detected; identical content with new mtime recognized as unchanged; pluggable hasher verified.*

**C2 — ledger + gate + journal (2 weeks).** The full safety core, tested through an edit-like harness (plain functions, no Pi imports). *Acceptance: stale read -> StaleBaseError (fail closed); fresh read -> pass; no observation -> pass; journal restores byte-identical pre-edit state; ring cap enforced; dedup returns pointer; knowledgeState returns exactly the valid set.*

**C3 — router + delta + public API (1 week).** Registry, routeFile, micro-delta computation and rendering; freeze `index.ts` exports. *Acceptance: profiles route by extension; unknown extensions take the generic path; delta output stable under line-ending differences.*

## 3. cace-py

### 3.0 Parser port and library survey (December 2026)

No TypeScript library is a true Rope/Jedi equivalent for Python — those are Python programs with Python runtimes. The TS ecosystem provides **parsers**, not semantic engines: the import closure, symbol table, and reference classification stay ours regardless of parser choice. Candidates surveyed:

| Candidate | Role | Fit for cace |
|---|---|---|
| project `.venv` interpreter (CPython stdlib `ast`) | Ground-truth AST of the exact grammar the project runs; exact spans; unambiguous syntax errors; jedi/rope installable into the same env | **Primary adapter** via the bridge worker (`doc/cace-python-bridge.md`) |
| node-tree-sitter + tree-sitter-python | Incremental, error-tolerant AST parsing; prebuilt native bindings; official grammars for python, typescript, javascript, c-sharp | **Recommended default parser adapter** for `.py`: exact node spans for symbols and imports; ERROR/MISSING nodes make broken modules detectable and fail-closed |
| py-ast (kriss-u) | Pure-TypeScript parser producing a CPython-compatible AST (lineno/col_offset/end positions) with unparse support | Zero-native-dependency alternative; young project, needs vetting against CPython fixtures before adoption |
| typescript compiler API / ts-morph | Full TS/JS AST plus type checker; ts-morph adds rename and find-references refactoring | Future cace-ts profile; the host already depends on `typescript ^5.6` |
| oxc / swc (napi bindings) | Very fast Rust JS/TS parsers (oxc ~3x swc); no full type checker | Only if ts-morph parse speed becomes a bottleneck; not v1 |
| @ast-grep/napi | Structural pattern search/rewrite across many languages via napi-rs | Possible structural-find helper later; pattern-level, not semantic |
| magic-string | Index-based application of many small edits with sourcemaps; tiny, stable, MIT | Candidate for compound edit application and delta rendering (host-side or core micro-delta); decide at C3 |
| jedi / rope (in the venv, via the bridge worker) | Full semantic engines | Capability-gated upgrades in the same worker; installed after user confirmation (P4) |

Decision (revised December 2026): cace-py exposes a `PythonParser` port (`parse(src) -> { imports, symbols, spans, errorNodes }`). The adapter chain is: **venv interpreter bridge** (a `.venv` guarantees a real CPython; its stdlib `ast` is the ground-truth parser, reached through a persistent subprocess worker) → **tree-sitter** (optional dependency, used when no interpreter resolves) → **regex-light** last. jedi and rope ride the same worker as capability-gated engines, installed only after user confirmation (P4). Every adapter reports its identity; degradation is never silent. The core logic stays in TypeScript; the Python worker is a stateless analysis service (data, not decisions). Reasoning and protocol: `doc/cace-python-bridge.md`.

### 3.1 Repository layout

```
cace-py/
  package.json          # depends on cace-core only
  src/
    parser/port.ts               # PythonParser interface: parse(src) -> { imports, symbols, spans, errorNodes }
    parser/venvBridge.ts         # primary adapter: project interpreter via the bridge worker (ground-truth CPython ast)
    parser/treeSitter.ts          # adapter over node-tree-sitter + tree-sitter-python (optional dependency, no-venv fallback)
    parser/fallback.ts            # regex-light import + outline extraction (last resort)
    bridge/worker.ts              # Node-side worker client: interpreter resolution, spawn, handshake, timeouts, restart budget
    bridge/worker.py              # worker core: stateless parse/usages/rename_preview service; jedi/rope capability-gated
    imports/graph.ts             # module -> imported modules (resolved against root; non-existent targets ignored)
    closure.ts                   # importersOf(module), closureStamps(modules) — the reverse-import closure
    symbols/outline.ts            # tolerant top-level/class/function outline for symbol minting
    symbols/symbolTable.ts        # Sym:<module>.<qualname> ids, body ranges, re-derivation after edits
    relocation.ts                 # three-case rule, half-open ranges, multi-hunk backward, rename succession
    adapters/findUsages.ts        # classify references: definition | read | write | import (extends host find_usages)
    adapters/checkAdapter.ts      # optional pyright subprocess wrapper, structured diagnostics
    index.ts
  tests/
    imports.test.ts closure.test.ts relocation.test.ts symbols.test.ts adapters.test.ts
    fixtures/                     # pkg/auth + pkg/billing scenario tree
```

### 3.2 Contracts

`parser/port.ts` is the single entry point for all Python parsing; `closure`, `symbols`, and `relocation` consume its output, never raw source, so the parser can be swapped without touching them. A module with error nodes is reported as unparseable: symbol minting and relocation refuse it (fall back to invalidation) while import edges from other modules still flow. Results carry an `engine` field (`venv-ast` | `tree-sitter` | `regex-light`) so observations record the analysis level that produced them.

`closure.ts` implements spec §3.1: when module M changes, every observation stamping M is invalid; a resolve answer spanning a symbol carries stamps for the definition module plus every import site module (`importersOf`, transitively bounded by what the answer actually references).

`relocation.ts` implements spec §3.4 verbatim: (1) before hunk -> unchanged; (2) after hunk -> shift by delta; (3) overlap -> invalidate. Half-open `[start, end)`; zero-length insert at `start` shifts, at `end` does not; multi-hunk processed from file end backward; rename succession via a `renamed` map; whole-file rewrite invalidates all regions; undo runs the rule in reverse. Invalidation is always the safe fallback: relocation never risks a wrong pointer.

### 3.3 Phases

**P1 — import graph + closure (1 week).** *Acceptance: the pkg/auth -> pkg/billing fixture yields the right `importersOf`; editing auth invalidates exactly the observations spanning the symbol or its import sites; relative imports handled; dynamic imports (`importlib`) documented as fail-open. With a fixture `.venv`, import extraction runs through the bridge worker with ground-truth spans; a fixture with a syntax error reports PARSE_ERROR with line data and is refused for minting; without any interpreter resolvable, the chain falls to tree-sitter and the answer reports its engine.*

**P2 — symbol table + region relocation (2 weeks).** *Acceptance: Sym ids stable across non-touching edits; all six relocation edge conventions covered by tests; relocation never produces a wrong pointer (property-based spot checks).*

**P3 — adapters (1-2 weeks).** find_usages classification upgrade (definition/read/write/import) + closure-stamped answers. Optional pyright wrapper. *Acceptance: reference classes correct on fixtures; resolve answers carry the closure stamp set.*

**P4 — engine upgrade path (~1 week, after P3).** jedi/rope ride the bridge worker: the handshake reports their availability; when missing, the host prompts and installs them into the project venv **only after explicit user confirmation** (never a non-venv interpreter), then re-handshakes. Semantic `usages` (jedi) and `rename_preview` (rope) slot in behind the same adapter interfaces; rename preview returns per-file new contents and never applies; the host applies them through the gate. *Acceptance: with engines present, reference classification matches or beats the ast engine on fixtures; install-after-confirm honored and refusal for non-venv interpreters tested; the no-venv path is unchanged and labeled.*

## 4. Host integration (pi-small-models, separate PRs)

- **PR-1 (core wiring):** `read` records observations after successful reads; `edit`/`write`/`insert` call `gateMutation`/`commitMutation` inside the existing `withFileMutationQueue`; edit result gains a micro-delta fragment. Opt-in via config until proven, then default. *Acceptance: existing test suite unchanged and green; new tests for stale-read rejection.*
- **PR-2 (python profile):** register cace-py's profile for `.py`; graph version bumps on Python mutations; no tool schema changes.
- **PR-3 (resolve):** optional tool (registered only in detected Python projects) exposing closure-stamped find_usages; keeps the conditional-tool-surface rule.
- **PR-4 (digest):** pi-manage-context consumes `ledger.knowledgeState()` to compile the trailing workspace digest and render staleness markers. Nothing in core changes.

## 5. Testing strategy

- `node:test` + tsx, same fixtures pattern as pi-small-models; no network, no DB.
- Fuzz list (spec Phase 6, run in CI): concurrent mutation + gate; same-content rewrite with new mtime; edit-of-edit chains; CRLF/LF mixed files.
- Determinism: same inputs produce identical stamps and digests (snapshot tests).

## 6. Metrics (wired in C2, reported in PR-1)

`STALE_BASE` rejection count; dedup hit rate; journal entry count; per-task token deltas measured host-side; re-read token volume after invalidation (the region-stamp trigger metric from the spec).

## 7. Milestones

| Milestone | Contents | Estimate |
|---|---|---|
| M1 | C0-C2: cace-core safety core shipped and CI-green | ~4 weeks |
| M2 | C3: public API frozen; PR-1 host wiring merged | ~2 weeks |
| M3 | P1-P2: cace-py closure + relocation; PR-2 | ~4 weeks |
| M4 | P3 + PR-3: resolve with classified references; P4 engines after confirmation (optional) | ~2-3 weeks |
| M5 | PR-4 digest in pi-manage-context; metrics review; region-stamp go/no-go | ~2 weeks |

Sequencing rationale unchanged from the spec: the safety core ships with no engines at all, engines arrive only behind the tool layer, and the digest is a projection built last.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Dynamic imports invisible to any syntax parser | fail-open: those edges absent from closure, so validity is over-approximated, never wrong; document per-module |
| Module has syntax errors | tree-sitter is error-tolerant: ERROR/MISSING nodes are detected and mark the module unparseable; minting and relocation refuse it (fall back to invalidation); the regex-light fallback reports the same state |
| tree-sitter native bindings unavailable on a platform | optional dependency: absence degrades to the regex-light fallback automatically; CI runs both paths |
| No `.venv` / no interpreter resolvable | adapter chain falls to tree-sitter, then regex-light; every answer reports its engine, never silent |
| Bridge worker crashes or hangs | persistent worker, per-request timeout, one restart budget, then BRIDGE_DEAD and the chain falls back |
| Engine install consent | install only after explicit user confirmation in the host UI, venv interpreters only; offline or failed installs reported, never silent |
| Whole-content journal snapshots grow | ring cap; patch-based entries behind the same API when metrics justify |
| sha256 default vs spec's blake3 | hasher is injectable; blake3 swap is a one-line change once a dependency-free option is chosen |

## 9. Decision log

- Library split (cace-core / cace-py) over single package: core is language-agnostic and must survive future profiles; decided December 2026.
- Host does tool registration; libraries never touch Pi APIs: keeps tool surface a host decision and the libraries host-agnostic.
- SHA-256 (32-byte truncated) as default stamp hash: zero-dependency; blake3 per spec remains the swap-in via the injectable hasher.
- One read observation per file in v1: matches the proven Claude Code `readFileState` model; region stamps deferred behind the same ledger API.
- Non-strict CAS in v1 (no read observation -> proceed): avoids breaking the host's existing behavior; strict mode is a host flag after M2.
- Real AST parsing over regex-only for cace-py (December 2026): tree-sitter + tree-sitter-python behind a PythonParser port as an optional dependency, regex-light as fallback. Reason: exact spans and ERROR-node detection serve precision; the earlier "regex/parser-light first" stance is superseded.
- TS/JS analysis (future cace-ts) stays on the typescript compiler API, wrapped by ts-morph if convenience wins: the host already depends on typescript, and it is the only TS/JS option with a real type checker (Jedi's actual counterpart). oxc/swc are speed fallbacks only.
