# cace — Coding Agent Context Engine: Specification

Status: stable (December 2026). Working name **cace** (coding agent context engine).

This document specifies the two libraries **cace-core** (file-type-agnostic precision machinery) and **cace-py** (the Python profile), plus the integration contract with host tool layers (pi-small-models today, other hosts later). The library build plan lives in `doc/cace-implementation-plan.md` alongside this file.

Priority order: (1) **precision**, fail closed, never act on unverified state; (2) **context size**, at near parity with precision.

## 1. Purpose and scope

### Goals

- A **single source of truth**: the filesystem. Everything the agent "knows" is a derived, stamped, verifiable projection of it.
- **Stale code is impossible, not merely unlikely**: edits are validated against content hashes at write time (compare-and-swap semantics).
- **One write primitive**: all mutations flow through a single `edit` tool with preview, atomicity, and an undo journal.
- **Cache-friendly prompt layout**: stable append-only prefix, mutable state only in a trailing block.
- **No creative components in state management**: no model-driven summarization of code, no dreaming. Eviction is deterministic.
- **Engine-agnostic tool layer**: jedi, rope, libcst, pyright, pytest are swappable adapters behind stable tool contracts.

### Priority order (decided)

1. **Precision**: fail closed; never act on unverified state; correctness beats convenience in every tradeoff.
2. **Context size, at near parity with precision**: after correctness, the binding constraint is tokens in the prompt. Consequences of this ranking:
   - Anything that removes content from the prompt without removing information (stamps, dedup pointers, staleness eviction, index-not-source digest, micro-delta notifications) is a **first-class feature, not an optimization**.
   - Every feature that adds context (digest detail, notification verbosity, evidence lines) must justify its token cost against the `local` profile budget.
   - Region-level stamps are a **planned follow-up, specified now**, implemented as soon as metrics show re-read token pressure, not an indefinite maybe.

### Non-goals

- Multi-agent orchestration.
- Learning or generative memory consolidation (that belongs to the personal companion track, not the coding track).
- Language support beyond Python in v1.
- A full IDE. The agent is an API-level kernel; UIs come later.

### Deployment profiles (decided: both, layered)

One kernel, two presentation profiles. Invariants and tool semantics are identical; only rendering differs.

| Profile | Constraints | Choices |
|---|---|---|
| `local` (small local models) | tight context, weaker instruction following | terse schemas, compact digest (tree and symbols only), short notifications, deterministic markers instead of provider history tools |
| `api` (frontier models) | token cost, provider cache rules | richer digest (outlines, test evidence), provider-side history substitution where available, larger dedup pointers |

## 2. System architecture

```mermaid
flowchart TD
  PA["Prompt assembler"] --> AG["Coding agent (LLM)"]
  AG --> TL["Tool layer (resolve, scan, edit, check, run)"]
  TL --> FS[("Filesystem, ground truth")]
  TL --> EN["Engine adapters (jedi, rope, libcst, pyright, pytest)"]
  EN --> FS
  TL --> OL["Observation ledger"]
  OL --> SS["Stamp store (content hashes)"]
  FS --> SS
  SS --> DC["Digest compiler"]
  DC -->|"trailing digest, each turn"| PA
  OL -->|"staleness markers"| PA
```

Layers, top to bottom:

1. **Prompt assembler**: builds the per-turn prompt. Stable prefix, append-only history, trailing workspace digest.
2. **Tool layer**: the only interface the model sees. Five tools, fixed contracts.
3. **Observation ledger**: what the agent has asked and what it learned, stamped against world versions.
4. **Stamp store**: content hashes of every module and a project graph version counter.
5. **Engine adapters**: third-party libraries, never exposed to the model by name.

## 3. Core data model

### 3.1 Ground truth and stamps

Every module gets a **content hash** (`blake3`, 32-byte truncated) recomputed on every access. mtime is used only as a cheap pre-filter for which files to re-hash; hashes are the authority. The unit of change is the **Python module** (the importable `.py` file), because that is Python's unit of import: packages are namespaces over modules, not units of change.

Stamp types:

| Stamp | Scope | Bumped by |
|---|---|---|
| `file:<path> = blake3:…` | one module | any write to that module |
| `graph = ver:<n>` | whole project | any module hash change |

**Closure rule (decided).** An observation's stamp set lists every module its answer depends on. When module M changes, every observation stamping M is invalid. For cross-file answers (`resolve`), the stamp set is the reverse-import closure: if a function in `pkg/auth` that `pkg/billing` imports is edited, every resolve answer spanning the definition or an import site of that symbol carries both module stamps and is invalidated. Package- or directory-level counters may later batch invalidation for speed on large trees, but per-module stamps plus closure propagation are the correctness mechanism. The project-wide `graph` version remains only as a coarse stamp for whole-tree answers (for example `run` results).

### 3.2 Observation records

A read result is never "the content of X". It is an **answer to a question, valid against a world version**:

```json
{
  "id": "obs_043",
  "turn": 17,
  "query": {
    "kind": "read | resolve | scan",
    "target": { "file": "pkg/mod.py", "range": [960, 1412] },
    "symbol": "Sym:pkg.mod.Parser.parse",
    "intent": "pre-edit | explore | verify"
  },
  "answer_ref": "turn:17:result",
  "stamps": {
    "file:pkg/mod.py": "blake3:9f2a…",
    "graph": "ver:218"
  }
}
```

Rules:

- Every answer carries the stamps of **everything it depends on**. A read depends on one file; a `resolve` answer depends on several files plus the graph version.
- The `intent` field records what the agent wanted to know, which is what enables later deduplication and targeted re-reading.
- Content is not copied into the ledger; `answer_ref` points at the history entry. The ledger stores metadata only.

### 3.3 Validity and knowledge state

- An observation is **valid** iff every stamp it carries equals current state. Validity is a hash-map lookup, not reasoning.
- The agent's **knowledge state** is the set of valid observations. It is computed, never maintained by hand or by a model.
- A repeated read whose stamps already have a valid observation returns `{"dedup": "obs_043"}` instead of resending content: token savings with zero staleness risk.
- **Invalidation never triggers automatic re-reads.** The CAS gate in `edit` compares base stamps against the filesystem directly: no model involvement, no tool call. A re-read happens only when the model itself needs current content in context to proceed. Granularity is therefore a context-size question only, never a correctness question; v1 uses whole-module stamps, with region stamps as a planned follow-up once metrics show re-read token pressure (priority 2).

### 3.4 Region relocation (design sketch, implemented with region stamps)

Two distinct situations, handled at different levels:

- **Semantic change** (code edited, moved, extracted): invalidate the affected observations, mint new symbol ids, re-read where the code now lives. This is the normal path and needs no relocation.
- **Positional shift** (code untouched, but its byte address moved because an edit landed earlier in the file): update the observation's pointer, keep the observation valid. Discarding it would force a re-read of identical content, which priority 2 forbids paying for.

The relocation rule is deterministic pointer bookkeeping in the tool layer; the model is never involved and content claims never change. For each edit hunk `(start, end)` with shift `delta = new_len - old_len`, applied to every region observation in the same file:

1. Observation entirely before the hunk: unchanged.
2. Observation entirely after the hunk: shift start and end by `delta`.
3. Observation overlapping the hunk: **invalidate** (v1 simplification; splitting into valid sub-observations is a later refinement gated on Phase 6 metrics).

Conventions and edge cases:

- **Anchors:** region observations are anchored by symbol id (`Sym:…`, body or span) where possible; the tool layer re-derives the current range from the symbol table after each edit. Raw byte ranges are the fallback for regions without a symbol anchor (comments, module fragments).
- **Multi-hunk edits:** apply the rule per hunk, processing hunks from the file's end backward.
- **Boundaries:** half-open ranges `[start, end)`; a zero-length insert at `start` shifts the observation, at `end` it does not.
- **Rename succession:** observations anchored on a pre-rename symbol id relocate through the edit notification's renamed map (old id to new id) instead of invalidating.
- **Whole-file rewrites:** no meaningful mapping exists; all region observations in the file invalidate. Fail closed.
- **Undo:** the journal's reverse patch runs the same relocation rule in the opposite direction, so restored state has correct pointers.

The invalidation fallback is always safe: whenever relocation is uncertain, the observation is discarded and the model re-reads. Relocation never risks a wrong pointer, at worst it forgoes a saving.

## 4. Tool contracts

All tools accept and return JSON with stable schemas. All locations are `file + byte offset` with line/column attached for human readability. Symbol ids (`Sym:<module>.<qualname>`) are the preferred stable coordinate.

### 4.1 resolve

Semantic retrieval. One endpoint merges definition lookup, type inference, references, signatures, and docstrings.

```json
{
  "target": { "symbol": "Sym:pkg.mod.Parser.parse" }
, "or": { "file": "pkg/mod.py", "offset": 1104 }
, "refs_scope": "project"
}
```

Response: definition sites, inferred type, all references classified as `definition | read | write | import`, signature, docstring, enclosing scope. Backed by jedi. Stamps: the reverse-import closure of every module containing a definition or reference (see the closure rule in 3.1).

### 4.2 scan

Navigational search when the symbol is unknown. Regex search, file and scope outlines, import graph listing. Deliberately cheap: no inference engine involved (stdlib `re` + `ast`). Stamps: the files listed or searched.

### 4.3 edit

The only write primitive. Two modes:

```json
{
  "mode": "semantic",
  "op": "rename | extract | move | inline",
  "symbol": "Sym:pkg.mod.Parser.parse",
  "params": { "new_name": "parse_stream" },
  "base": { "observations": ["obs_043"], "implicit": "latest_read(pkg/mod.py)" }
}
```

```json
{
  "mode": "patch",
  "file": "pkg/mod.py",
  "old": "def parse(self, src):\n    …",
  "new": "def parse(self, src, *, strict=False):\n    …",
  "base": { "observations": ["obs_041"] }
}
```

Behavior:

1. Resolve the base observation(s) the edit is grounded in; default is the latest read observation per touched file.
2. **CAS check**: recompute current hashes. If any base stamp mismatches, fail with `STALE_BASE` and a list of what changed. Never best-effort-apply.
3. Apply (semantic ops via rope, patterned mass edits via libcst, local patches via exact-match replace), write to the **undo journal** (every successful edit appends a reverse patch).
4. Invalidate ledger observations carrying the old stamps; record the edit as a new observation.
5. Return a **notification with micro-delta**, never the whole file:

```json
{
  "ok": true,
  "files_touched": 3,
  "delta": { "pkg/mod.py": "+12/-9", "lines": [40, 58] },
  "symbols": { "renamed": { "Sym:pkg.mod.Parser.parse": "Sym:pkg.mod.Parser.parse_stream" } },
  "new_stamps": { "graph": "ver:219" },
  "journal": "jrn:0031"
}
```

Error codes: `STALE_BASE` (re-read required), `NO_UNIQUE_MATCH` (ambiguous old string), `SYMBOL_NOT_FOUND` (semantic op anchor vanished, attempt relocation before failing).

### 4.4 check

Fast mid-loop verification: parse, import resolution, and (optionally) type check on touched files only. Returns structured diagnostics with file, range, code. Never executes project code. Backed by `ast` parse plus pyright/mypy in read-only mode.

### 4.5 run

Ground truth execution: tests or commands with timeout, captured stdout/stderr/exit code, and a declared side-effect class (`read-only | writes-tree | external`). **Run results are full observations (decided):** each result is stamped with the module set it exercised (or the project `graph` version for whole-suite runs) plus the command line and exit code. The digest renders test evidence as valid or stale against current code, so a "tests green" claim can never silently outlive the code it tested.

## 5. Context engine

### 5.1 Prompt layout

| Region | Mutability | Content |
|---|---|---|
| System prompt | frozen | role, tool schemas, invariants |
| History | append-only | turns, tool calls, notifications, error traces |
| Trailing block | rebuilt each turn | workspace digest |

The mutable code view lives **at the end of the prompt**, never after the system prompt. Rationale: a prefix that changes in place invalidates the KV-cache from the change point onward (cached input is roughly 10x cheaper than uncached), and attention is strongest near the ends of the context. Stable prefix, append-only middle, fresh tail.

### 5.2 Workspace digest

Compiled deterministically before each model call. Contents:

- File tree with sizes and per-file hash prefixes (8 hex chars for display).
- Symbol outline for files the agent has touched or observed this session, plus entry-point modules.
- Active task plan (narrative, the only low-precision zone).
- Current `graph` version and turn number.
- Test evidence line: latest `run` observations with validity (valid or stale) against current code.

The digest is an **index, not full source**: the model requests exact slices through `resolve`/`scan`. Full file contents in the prompt are a token bomb and stale the instant after any edit.

### 5.3 Staleness eviction

Deterministic, mechanical, runs after every successful edit:

- For each ledger observation whose stamps no longer match, append a fixed marker to the affected history entry's replacement view: `[superseded by ver:219, see digest]`. History is append-only; markers are rendered by the prompt assembler, so raw history is never rewritten (enables cache-friendly output where the inference stack supports masked rewriting; assembler-level substitution otherwise).
- Errors and stack traces from `run`/`check` are **never compacted**.
- No model participates in eviction at any point.

### 5.4 Edit turn sequence

```mermaid
sequenceDiagram
  participant A as Agent
  participant T as Tool layer
  participant L as Ledger
  participant F as Filesystem
  A->>T: edit(spec, base observations)
  T->>L: fetch stamps of base observations
  T->>F: recompute current hashes
  alt stamps mismatch
    T-->>A: STALE_BASE, what changed
    A->>T: resolve or read fresh slice
  else stamps match
    T->>F: apply change, append undo journal
    T->>L: invalidate superseded observations
    T->>L: record edit observation, new stamps
    T-->>A: notification with micro-delta
  end
```

## 6. Engine bindings

| Engine | Behind | Used for | Fallback |
|---|---|---|---|
| jedi | resolve | definitions, references, types, signatures | rope's codeassist |
| stdlib re + ast | scan | grep, outlines, import listing | none needed |
| rope | edit (semantic) | rename, extract, move, inline | patch mode |
| libcst | edit (pattern) | mass formatting-preserving codemods | patch mode |
| pyright or mypy | check | diagnostics | ast parse only |
| pytest / shell | run | tests, commands | none |

Adapter interface: each engine sits behind a narrow internal protocol (e.g. `class Resolver: def resolve(target) -> ResolveResult`). Swapping jedi for another resolver changes no tool schema and no prompt content.

## 7. Invariants

1. **Single source of truth**: every claim about code content in history is stamped; unstamped claims about current code cannot exist by construction.
2. **No write without a valid base**: `edit` always fails closed on stamp mismatch.
3. **One write door**: atomicity, preview, and rollback exist in exactly one place.
4. **Deterministic state management**: no model output ever modifies the ledger, digest, or history.
5. **Eviction removes tokens, not information**: the filesystem plus undo journal can reconstruct any prior prompt state exactly.
6. **Append-only middle**: raw history is never edited; only rendered views substitute markers.

## 8. Implementation plan

> **Superseded:** this section describes the original single-kernel plan. The decided architecture is now the library split into `cace-core` and `cace-py` with a thin host integration in pi-small-models; the current build plan is `doc/cace-implementation-plan.md`. The phases below remain valid as a description of the *safety core* (Phases 0-2, now cace-core) and the *engine layers* (Phases 3-4, now cace-py); the kernel scope was dropped because the host (Pi) owns the agent loop.

### Package layout

```
cace/
  stamps/        hash_store.py, graph_version.py
  ledger/        observation.py, validity.py, symbols.py
  tools/         resolve.py, scan.py, edit.py, check.py, run.py
  engines/       jedi_adapter.py, rope_adapter.py, libcst_adapter.py,
                 checker_adapter.py
  context/       digest.py, prompt_assembler.py, eviction.py
  journal/        undo.py
  api.py         Kernel: turn(prompt) -> (tool_calls, prompt)
tests/
  conftest.py    demo project fixture tree
```

Dependency set: `jedi`, `rope`, `libcst` (optional), `pyright` or `mypy` (subprocess), stdlib `hashlib`/`ast`/`difflib`.

### Phase 0: Ground truth (approx. 1 week)

- `hash_store`: blake3 hashing, mtime pre-filter, watch loop.
- `graph_version`: monotonic counter over hash changes.
- Fixture demo project for tests.

**Acceptance**: mutating a file between two store snapshots is detected; identical content rewritten with a new mtime is recognized as unchanged.

### Phase 1: Write door (approx. 2 weeks)

- `edit` patch mode only: exact-match replace with uniqueness check.
- CAS validation against hash store; `STALE_BASE` path.
- Undo journal with reverse patches.
- Micro-delta notifications via `difflib`.

**Acceptance**: an edit based on a superseded read fails with `STALE_BASE` in a concurrent-modification test; journal restores byte-identical pre-edit state; non-unique `old` fails with `NO_UNIQUE_MATCH`.

### Phase 2: Observation ledger (approx. 1 week)

- Observation records, stamp bookkeeping, validity lookup, `intent` capture.
- Dedup: repeated valid reads return pointers.

**Acceptance**: knowledge state query returns exactly the valid observation set after a scripted read/edit/read sequence; dedup saves content tokens on the second read.

### Phase 3: Retrieval tools (approx. 2 weeks)

- `scan` on stdlib (outline, regex, imports).
- `resolve` behind the jedi adapter; symbol id minting (`Sym:<module>.<qualname>`).
- Multi-file stamping for resolve answers.

**Acceptance**: resolve on the fixture project returns correctly classified references; renaming a symbol changes stamps of exactly the referencing files.

### Phase 4: Semantic edits (approx. 2 weeks)

- rope adapter: rename, extract, move, inline, hierarchy-aware rename.
- Relocation attempt before `SYMBOL_NOT_FOUND` failure.
- libcst adapter for pattern mode.

**Acceptance**: rename flows through ledger correctly (old observations invalidated, new symbol ids minted); a rename across 3 fixture files yields one atomic journal entry.

### Phase 5: Context engine (approx. 2 weeks)

- Digest compiler (tree, outlines, plan, versions).
- Prompt assembler with stable prefix, history, trailing digest.
- Eviction markers in rendered views.

**Acceptance**: digest byte-stable across two assembler runs with unchanged state; after an edit, only the digest tail and new turn differ between prompts (prefix hash unchanged, cache-friendly); superseded history entries render with markers.

### Phase 6: check, run, hardening (approx. 1-2 weeks)

- `check` (parse + optional type check on touched files), `run` (timeout, capture, side-effect classes).
- Metrics: KV-cache prefix hit rate, `STALE_BASE` rejection count, tokens per task, dedup hit count, and re-read token volume after invalidation (the trigger metric for implementing region stamps).
- Fuzz the CAS path: concurrent edits, same-content rewrites, edit-of-edits.

**Acceptance**: 100-turn scripted session stays within a bounded token budget via eviction and dedup; zero silent stale writes across the fuzz suite.

### Suggested sequencing rationale

Phases 0-2 build the safety core with no third-party engines at all, so the hardest invariants are testable in isolation. Engines arrive only in Phases 3-4 behind the tool layer, so a bad engine can never corrupt the ledger. The context engine is last because it is a projection: it can only be correct once what it projects is correct.

## 9. Risks and open questions

| Risk | Mitigation |
|---|---|
| jedi inference wrong or slow on large repos | adapters are swappable; resolve answers can be scoped (`refs_scope`) |
| rope rename making undesirable sibling changes | dry-run first, diff preview in notification, journal rollback |
| stamp granularity too coarse (file-level) invalidating too much | region stamps for big files; measured in Phase 2 metrics |
| digest growth over long sessions | outline depth per file capped; only session-touched files outlined |
| provider without cache-friendly history substitution | markers rendered per provider; raw history untouched |
| undo journal growth | size-capped ring journal with explicit flush points |

Resolved decisions: deployment is both targets via layered profiles; stamp granularity is whole-module in v1 with region stamps deferred as a token optimization; invalidation propagates per module along the reverse-import closure, with package counters only as a possible batching optimization; `run` results are full observations stamped with the modules they exercised.

Open questions for later: multi-project workspaces, notebook support, and invalidation batching on very large trees.
