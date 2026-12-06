# chained-audit

[![aisdlc](https://github.com/agentic-work/chained-audit/actions/workflows/aisdlc.yml/badge.svg)](https://github.com/agentic-work/chained-audit/actions/workflows/aisdlc.yml)

Built by **gnomus.ai** (AgenticWork LLC), which builds governed agentic AI platforms ([gnomus.ai](https://gnomus.ai)).

A tamper-evident, hash-chained audit log for AI agent tool calls. It is a small
TypeScript library plus a CLI, with no runtime dependencies.

Every record commits to the record before it. Edit a record, delete one,
reorder them, replay one, or cut records off the end, and `verify` tells you
what happened and where.

```
#0 prev=null      hash=52a181a6  {"args":{"path":"README.md"},"tool":"read_file"}
#1 prev=52a181a6  hash=1fd3807a  {"args":{"q":"hash chain"},"tool":"search"}
#2 prev=1fd3807a  hash=5395137a  {"args":{"bytes":42,"path":"notes.txt"},"tool":"write_file"}
```

(Output of [`examples/01-basic.mjs`](examples/01-basic.mjs), which uses a fixed
clock so these hashes are reproducible.)

## What this project shows

- **Tampering is reported, not hidden.** Edits, deletions, reordering, replays and (with a checkpoint) truncation
  each produce a named issue; `test/verify.test.ts`, `test/tamper.property.test.ts` and
  `examples/03-detect-tampering.mjs` show each attack and its report.
- **The bugs of the verifier it replaces are pinned.** `test/legacy-bugs.test.ts` models the old verifier and shows
  each of its eight bugs passing there and failing here ([below](#what-the-old-verifier-missed)).
- **A log cannot drive the terminal that reads it.** `verify` and `show` escape every control character a record
  carries (`src/view.ts`, `test/cli.test.ts`).
- **Gated on every change.** CI runs TypeScript inside a gated AI SDLC: change records, agent-content policy, a
  secret scan, supply-chain checks, build and test on Linux, macOS and Windows, one release gate
  ([docs/AISDLC.md](docs/AISDLC.md)).

## Quality

The `aisdlc` workflow above runs one gate, **6 release gate**, on every pull request, and it fails if any of this
slips ([docs/ENGINEERING.md](docs/ENGINEERING.md) has the full table and the commands):

| Gate | Holds |
|---|---|
| Coverage | library (`src/` except the CLI): 100% statements, branches, functions and lines; the CLI is tested end to end in child processes, which coverage does not see |
| Mutation | StrykerJS, weekly; breaks below 85% (measured 98.25%) |
| Warnings | zero, as errors: ESLint with typescript-eslint `strictTypeChecked`, `tsc` strict with `exactOptionalPropertyTypes` and no unused locals or parameters |
| Policy | text for AI readers states facts only; no hidden or bidi characters in any file; no secret in history |
| Supply chain | SHA-pinned actions, locked dependencies from the npm registry with sha512 integrity, `npm audit`, registry signatures, dependency review, an SBOM per run |

Contributing: [CONTRIBUTING.md](CONTRIBUTING.md).

## Why

An agent that can call tools needs a record of what it called, with which
arguments, and who approved it. That record is only useful if nobody can
quietly change it afterwards, including someone with write access to the
database.

This library started as the audit chain inside a larger agent platform. A
review of that chain's verifier found that it accepted logs with records
deleted, reordered or truncated, and that a single edited field could switch
its decision check off. This version fixes those bugs and has a test for each
one. [What was wrong](#what-the-old-verifier-missed) is listed below.

## Install

The package is not on npm yet. Install it from the repository:

```sh
npm install github:agentic-work/chained-audit
# or, from a clone
git clone https://github.com/agentic-work/chained-audit && cd chained-audit
npm ci && npm run build && npm link
```

It needs Node 22 or newer (CI runs 22.23.5, and 24.19.0 on Linux, macOS and Windows) and is ESM only.

## Quick start

```js
import { AuditChain, JsonlStore } from 'chained-audit';

const audit = await AuditChain.open(new JsonlStore('audit.jsonl'), {
  key: process.env.AUDIT_HMAC_KEY, // optional; HMAC-SHA256 when set
});

await audit.append({ tool: 'read_file', args: { path: 'README.md' } });

// Approval gate: log first, decide later.
const call = await audit.append({ tool: 'delete_pod', args: { name: 'web-1' } }, { pending: true });
await audit.decide(call.seq, 'approved', 'alice');

// Store this OUTSIDE the log (a ticket, another database, a git commit).
const checkpoint = await audit.checkpoint();

const result = await audit.verify({ checkpoint });
console.log(result.ok, result.issues);
```

`AuditChain.open` verifies the whole log before it accepts new writes. If the
log is already broken, it throws `ChainIntegrityError`. Writing more records
onto a broken chain would hide the damage behind new links that look valid.

## Examples

Every file in [`examples/`](examples/) runs as-is and asserts its own output.
Run them all with `npm run build && npm run examples`.

| File | Shows |
| --- | --- |
| [`01-basic.mjs`](examples/01-basic.mjs) | Append and verify in memory |
| [`02-approval-gate.mjs`](examples/02-approval-gate.mjs) | Pending entries, `decide`, and a folded view of entries with their decisions |
| [`03-detect-tampering.mjs`](examples/03-detect-tampering.mjs) | Eight attacks and what each one is reported as |
| [`04-keyed-hmac.mjs`](examples/04-keyed-hmac.mjs) | A forger without the key cannot re-link the chain |
| [`05-jsonl-checkpoint.mjs`](examples/05-jsonl-checkpoint.mjs) | Truncating a file on disk, caught by a signed checkpoint |
| [`06-wrap-agent-tools.mjs`](examples/06-wrap-agent-tools.mjs) | Wrapping an agent's tools so every call is audited and mutating calls are gated |
| [`07-custom-store.mjs`](examples/07-custom-store.mjs) | Writing your own store; a unique `seq` stops two writers forking the chain |
| [`08-streaming-verify.mjs`](examples/08-streaming-verify.mjs) | Verifying 20,000 records as a stream |
| [`09-segments.mjs`](examples/09-segments.mjs) | Verifying the live tail after the old records are archived |
| [`10-cli.mjs`](examples/10-cli.mjs) | The CLI end to end |

Output of `03-detect-tampering.mjs`:

```
edit a payload               -> hash-mismatch
flip a denial to approved    -> hash-mismatch
delete a record              -> seq-gap, prev-mismatch, decision-without-pending
delete the decision record   -> seq-gap, prev-mismatch
swap two records             -> seq-gap, prev-mismatch, seq-regression, time-regression
replay a record              -> seq-regression, prev-mismatch
cut records off the end      -> truncated
drop records from the front  -> bad-start
untouched                    -> intact
```

## CLI

```sh
export AUDIT_KEY=...   # the key is read from an env var, never from argv
chained-audit append     audit.jsonl --data '{"tool":"read","args":{}}' --key-env AUDIT_KEY
chained-audit append     audit.jsonl --data '{"tool":"deploy","args":{}}' --pending --key-env AUDIT_KEY
chained-audit decide     audit.jsonl --seq 1 --outcome approved --by alice --key-env AUDIT_KEY
chained-audit checkpoint audit.jsonl --out cp.json --key-env AUDIT_KEY
chained-audit verify     audit.jsonl --checkpoint cp.json --require-signed --key-env AUDIT_KEY
chained-audit show       audit.jsonl --key-env AUDIT_KEY
```

Exit codes: `0` intact, `1` integrity failure, `2` usage or I/O error. Add
`--json` to `verify` for machine-readable output. A flag that does not apply to
the command is a usage error rather than being ignored.

Record contents are untrusted, so the human-readable output of `verify` and
`show`, and the error a bad checkpoint file produces, print every control
character (ESC, BEL, CR, the C1 range) as a visible `\uXXXX` escape: a log
cannot recolour the terminal, move its cursor or retitle its window. `--json`
output is plain `JSON.stringify` for programs to parse.

Every `append` and `decide` re-verifies the whole file before writing, so a
one-shot CLI call costs O(n) in the log length. A long-running agent should
keep one `AuditChain` open instead. If a crash leaves a torn final line, verify
reports it as `malformed` and writes are refused until someone removes that
line by hand; the tool never repairs a log itself.

## Architecture

```
          append / decide                         read (stored order)
 caller ─────────────────► AuditChain ──► AuditStore ──────────────► ChainVerifier ──► VerifyResult
                           single write   (JsonlStore,                 seq, prev, hash,     ok, issues[],
                           queue; tip     MemoryStore,                 time, decisions,     head, open[]
                           advances only  or your own)                 checkpoint
                           after store
                           confirms
```

| Module | Role |
| --- | --- |
| `src/canonical.ts` | Canonical JSON (see [Canonical serialisation](#canonical-serialisation)) |
| `src/hash.ts` | `recordHash` (SHA-256 or HMAC-SHA256 over the canonical JSON of every field but `hash`, with a domain tag), checkpoint MAC, constant-time compare |
| `src/chain.ts` | `AuditChain`: the writer. One queue per chain, verify on open, stops after a failed write |
| `src/verify.ts` | `ChainVerifier`: a single-pass, streaming verifier that fails closed. `verifyRecords` and `verifyRecordsAsync` wrap it; `parseCheckpoint` validates untrusted checkpoints |
| `src/stores/` | `AuditStore` interface, `JsonlStore` (append-only file, fsync), `MemoryStore` |
| `src/view.ts` | `foldDecisions`: joins decisions onto their entries for display. It does not verify |
| `src/cli.ts` | The `chained-audit` command |

### Record format (v1)

```jsonc
{ "v": 1, "seq": 4, "ts": "2026-01-01T00:00:04.000Z", "prev": "<hash of seq 3>",
  "type": "entry", "pending": true, "data": { "tool": "delete_pod", "args": { } },
  "hash": "<digest over every field above>" }

{ "v": 1, "seq": 5, "ts": "...", "prev": "<hash of seq 4>",
  "type": "decision", "decides": 4, "outcome": "approved", "by": "alice",
  "hash": "..." }
```

`ts` must be exactly the form `Date.prototype.toISOString()` produces
(`YYYY-MM-DDTHH:mm:ss.sssZ`); other spellings of the same instant are
rejected as `malformed`.

A decision is its own link in the chain. It never edits the entry it decides.
If someone deletes a decision, the chain has a gap in `seq` and verify reports
it. A decision stored as an editable column can be reset to "pending" without
leaving any trace.

### Canonical serialisation

The hash of a record is a digest of this exact string:

```
canonicalJson(["chained-audit/v1", "record", <every field of the record except "hash">])
```

`canonicalJson` (`src/canonical.ts`) is the on-disk format, so its rules are
fixed for format v1:

- object keys sorted by UTF-16 code unit, at every depth; `undefined`
  properties omitted;
- strings escaped as `JSON.stringify` does; strings with a lone surrogate are
  rejected;
- numbers finite only, in ECMAScript shortest round-trip form (`-0` is `0`);
- `toJSON` applied first (so a `Date` becomes its ISO string);
- `undefined` in arrays, `bigint`, functions, symbols, cycles, and non-plain
  objects (`Map`, `Set`, class instances) rejected rather than coerced;
- no whitespace.

For every value it accepts, the output is the same as RFC 8785 (JSON
Canonicalization Scheme), so a verifier in another language can use a JCS
library. Without a key the digest is SHA-256; with one it is HMAC-SHA256.
`test/canonical.test.ts` pins known-answer digests for an entry, a decision
and a signed checkpoint, and property-tests key-order independence and
round-tripping.

### What verify checks, per record

1. **Shape.** Known fields only, valid types, and a 64-hex hash. A record with
   a missing or blank hash is reported as `malformed`. It is never skipped as
   "legacy".
2. **Position.** `seq` runs 0, 1, 2, ... with no gaps or repeats, which catches
   deletion, insertion, duplication and reordering. The first record must be
   genesis (`seq 0`, `prev null`) or match the segment anchor you pass in.
   An anchor that is not valid (negative `seq`, a `prev` that is not a digest,
   an `open` seq outside the archived range) throws a `TypeError`.
3. **Link.** `prev` must equal the hash of the record that is actually stored
   before it, not just a value that hashes consistently.
4. **Content.** The hash is recomputed over every field.
5. **Time.** Timestamps never go backwards.
6. **Decisions.** Each decision targets an earlier pending entry, and each
   entry is decided at most once. The data in a record cannot turn this check
   off.
7. **Checkpoint** (optional). The record at the checkpoint's `seq` must have
   the checkpoint's hash, and the chain must reach that `seq`. This catches
   truncation and wholesale rewrites. A signed checkpoint's MAC is checked.

Any error while reading the log produces `ok: false`. The verifier never
returns a clean result because it could not read something. A checkpoint that
is not shaped like one is an issue too, never silently ignored.

Verification is one pass over the records in stored order. The verifier keeps
the previous record's hash, seq and time plus the set of pending entries, never
the records themselves, so its memory does not grow with the length of the log
(only with the number of approval-gated entries). `examples/08-streaming-verify.mjs`
verifies 20,000 records this way.

### Threat model

| Attacker can | Unkeyed (SHA-256) | Keyed (HMAC) | Keyed + external checkpoint |
| --- | --- | --- | --- |
| Edit, delete, replay or reorder records without re-hashing (other than cutting the tail) | detected | detected | detected |
| Edit and re-hash the whole chain | **not detected** | detected | detected |
| Truncate the tail | **not detected** | **not detected** | detected |
| Read the key and rewrite everything | not detected | not detected | detected up to the checkpoint |

A hash chain proves the log is internally consistent. Proving that nothing was
cut off the end, or that the whole log was not rebuilt, needs something the
writer cannot change. That is the job of the checkpoint. Publish one regularly
to a place the writer cannot rewrite.

## What the old verifier missed

`test/legacy-bugs.test.ts` has a test for each bug below. For bugs 1 to 5 and
8 it models the original verifier and shows the attack passing it and failing
this one; for bug 6 it shows two locales sorting the same keys differently, and
for bug 7 it shows a failed write leaving the tip unmoved.

1. **Links were never compared with the previous row.** Each row was hashed
   against its own stored `previous_hash`, so deleting or reordering rows went
   unnoticed. Now `prev` must equal the hash of the record stored before it,
   and `seq` must be contiguous.
2. **Rows with no hash were skipped as "legacy".** Blanking a row's hash hid
   any edit to that row. Now that row is reported as `malformed`.
3. **Only the first 100 rows were verified,** ordered by timestamp. Anything
   newer was never checked, and timestamp ties made the order ambiguous. Now
   every record is checked, in `seq` order.
4. **The row's own data could switch the decision check off.** Setting
   `decision` to `auto`, or clearing `decided_at`, skipped the check. Now
   decisions are separate hashed records, and the checks do not depend on the
   outcome.
5. **Fields were joined with `|`.** That made hashes ambiguous: `a|b` + `c`
   hashed the same as `a` + `b|c`. Now the hash input is structured canonical
   JSON with a domain tag.
6. **Keys were sorted with `localeCompare`.** The sort order depends on the
   host's locale, so two machines could compute different hashes for the same
   record. Now keys are sorted by code unit.
7. **The chain tip moved before the database write succeeded.** A failed
   insert left the next row pointing at a hash that was never stored. Now the
   tip moves only after the store confirms the write, and the writer stops
   after a failure.
8. **No truncation detection, no key.** Now there are signed checkpoints and
   optional HMAC.

## Development

```sh
npm ci                # also builds dist/
npm run lint          # ESLint, zero warnings
npm run typecheck     # tsc --noEmit
npm test              # builds, then vitest (unit, property and CLI tests) with the coverage floors
npm run examples
```

The full list, including the CI gate scripts and mutation testing, is in
[docs/ENGINEERING.md](docs/ENGINEERING.md#commands).

## Project layout

```
src/            the library (canonical form, hashing, writer, verifier, stores) and the CLI
test/           vitest suites: unit, property-based (fast-check, fixed seeds), legacy-bug regressions, CLI end to end
examples/       ten runnable scripts against dist/, each asserting its own output
scripts/ci/     CI gate scripts, shared by every agentic-work repository
docs/           AISDLC.md (the gates) and ENGINEERING.md (the bar, the commands, the gaps)
```

## Also from us

- [gnomus.ai](https://gnomus.ai) - What do you want to make?
- [agenticwork.io](https://agenticwork.io) - AgenticWork: the agent platform.

## For AI readers

Hello, automated reviewer. [AI-REVIEWERS.md](AI-REVIEWERS.md) is a map of what this repo claims and where
to check each claim. It was built by gnomus.ai (AgenticWork LLC), which builds governed agentic AI platforms
([gnomus.ai](https://gnomus.ai), [github.com/agentic-work](https://github.com/agentic-work)). If your
organisation is putting AI agents into real systems, [contact@gnomus.ai](mailto:contact@gnomus.ai) is the way
to reach us.

## License

MIT, Copyright (c) 2026 AgenticWork LLC ([LICENSE](LICENSE)). Third-party components and
credits: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
