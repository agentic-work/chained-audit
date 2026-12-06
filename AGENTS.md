# chained-audit: guide for coding agents

A tamper-evident, hash-chained audit log for AI agent tool calls: a TypeScript library and CLI with no runtime
dependencies (Node 22+, ESM). Each record carries a contiguous `seq`, the previous record's hash in `prev`, and a
SHA-256 or HMAC-SHA256 digest over the canonical JSON of all its other fields. A single-pass verifier reports edits,
deletions, insertions, replays, reordering, back-dating, invalid approval decisions and (given an external
checkpoint) truncation and wholesale rewrites. It was carved out of a larger agent platform whose verifier had the
bugs listed in the README section "What the old verifier missed"; `test/legacy-bugs.test.ts` reproduces them.
Public repo: github.com/agentic-work/chained-audit. MIT. Written in TypeScript.

## Areas

| Area | Folder | Guide |
|---|---|---|
| Library and CLI | `src/` | this file, "Architecture map" |
| Tests (vitest, fast-check) | `test/` | this file, "Build, test, verify" |
| Runnable examples | `examples/` | [README.md](README.md#examples) |
| CI gate scripts | `scripts/ci/` | [docs/AISDLC.md](docs/AISDLC.md) |
| CI (GitHub-hosted runners) | `.github/workflows/` | [aisdlc.yml](.github/workflows/aisdlc.yml) |

`dist/` is build output (`npm run build`, also run by `npm ci` through the `prepare` script); never edit it by hand.
`coverage/`, `reports/` and `.stryker-tmp/` are tool output and are not committed.

## Shared contracts (change them in every place at once, or not at all)

- **The v1 on-disk format** (canonical JSON, the domain tag, the record shape): defined in `src/canonical.ts`,
  `src/hash.ts` and `src/types.ts`, pinned by the known-answer digests in `test/canonical.test.ts`. Any change to
  them changes every hash: bump `FORMAT_VERSION` and the known-answer vectors together.
- **The CLI's exit codes and output** (0 intact / done, 1 integrity failure, 2 usage or I/O error; control characters
  from records escaped in every human-readable line): defined in `src/cli.ts`, pinned by `test/cli.test.ts` and
  `examples/10-cli.mjs`.
- **CI gate scripts** (`scripts/ci/check-pr.mjs`, `check-agent-content.mjs`, `check-line-length.mjs`,
  `work-tree-files.mjs` and their tests): identical in every agentic-work repository. Change them in the
  shared template first, then copy them unchanged. `check-lockfile.mjs` is copied unchanged from gnomuschess.

## Rules for changes

- Behaviour changes need a failing test first (red, then green). Refactors keep existing tests green.
- Run the checks for every area you touch and read the output before saying it passes.
- Never call a real AI model or agent CLI from tests or scripts: use fakes.
- Text for AI readers (`AI-REVIEWERS.md`, `public/llms.txt`, `public/humans.txt`, "For AI readers" notes) states
  facts and gives no instructions; `scripts/ci/check-agent-content.mjs` enforces it.
- Record contents are untrusted. Anything that prints them, or a message quoting them, to a terminal goes through
  `escapeControl` (`src/view.ts`).
- Copyright lines read exactly `Copyright (c) 2026 AgenticWork LLC`; a manifest's author field reads
  `AgenticWork LLC`. No co-author trailers in commits, and no tool or model credit in any file.

## Architecture map

| Path | Responsibility |
| --- | --- |
| `src/canonical.ts` | Canonical JSON (the hashed byte format) and `toJsonValue` normalisation |
| `src/hash.ts` | Record digest with domain tag, checkpoint MAC, constant-time digest compare |
| `src/types.ts` | Record, checkpoint and issue types; `FORMAT_VERSION` |
| `src/verify.ts` | `ChainVerifier` (streaming, fail-closed), shape validation, `parseCheckpoint`, `verifyRecords[Async]` |
| `src/chain.ts` | `AuditChain` writer: serialised write queue, verify-on-open, stop-after-failed-write, checkpoints |
| `src/stores/store.ts` | `AuditStore` interface (append + ordered replay) and `UnreadableRecord` |
| `src/stores/jsonl.ts` | Append-only JSON Lines file store with optional fsync |
| `src/stores/memory.ts` | In-memory store used by tests and examples |
| `src/view.ts` | `foldDecisions`: display-only join of decisions onto entries (does not verify) |
| `src/cli.ts` | `chained-audit` command: verify, checkpoint, append, decide, show |
| `test/` | Vitest suites: unit, property-based (fast-check, fixed seeds), legacy-bug regressions, CLI end to end |
| `examples/` | Ten runnable scripts against `dist/`, each asserting its own output |

## Key design decisions

1. **Verification is one streaming pass with constant per-record state.**
   `src/verify.ts:181` (`ChainVerifier`) keeps only the expected next `seq`
   and `prev`, the latest time, and a map of pending entries
   (`src/verify.ts:201`). It never holds records, so `verifyRecordsAsync` can
   consume a database cursor or file stream of any length. Tradeoff: memory is
   O(number of approval-gated entries), because detecting a duplicate decision
   requires remembering which entries were already decided.

2. **Links are checked against the record actually stored before, not the
   record's own `prev`.** `src/verify.ts:291` (contiguous `seq`) and
   `src/verify.ts:311` (`prev` equals the preceding stored hash). Checking each
   record only against its own `prev` was the original bug that accepted any
   subset of records in any order. After a bad record the verifier resynchronises
   from the stored values (`src/verify.ts:369`) so one edit yields a local report
   instead of a cascade. Tradeoff: a reorder can produce several issue kinds for
   one attack; callers should treat `ok` as the verdict and `issues` as
   diagnostics.

3. **The hash covers every field through an explicit canonical form.**
   `src/hash.ts:32` hashes `canonicalJson([DOMAIN, 'record', body])` where
   `body` is the whole record minus `hash`. `src/canonical.ts` sorts keys by
   code unit, rejects lone surrogates (`src/canonical.ts:43`), non-finite
   numbers and non-plain objects (`src/canonical.ts:81`). Its output equals
   RFC 8785 for every accepted value. Tradeoff: some JavaScript values (`Map`,
   class instances, `NaN`) are rejected at `append` instead of coerced; the
   strictness is what keeps two different inputs from sharing a hash. Shape
   validation also rejects unknown fields and any `ts` not in
   `toISOString()` form (`src/verify.ts:67`), so no field has two spellings.

4. **Approval decisions are separate chained records.** A pending entry is
   decided by a later `decision` record (`src/chain.ts:113`), checked at
   `src/verify.ts:339`. Deleting or editing a decision breaks the chain;
   nothing in the record's data can switch the check off. Tradeoff: reading
   "current status" needs a fold (`src/view.ts`) rather than a column lookup.

5. **The writer is a single serialised queue that advances only after the store
   confirms.** `src/chain.ts:167` (`enqueue`) chains every write so concurrent
   `append` calls cannot fork the chain; `src/chain.ts:153` moves the tip only
   after `store.append` resolves and, on failure, latches `ChainWriteError`
   (`src/chain.ts:159`) because the record may or may not have landed. Tradeoff:
   one writer per store; multiple processes need a store with a unique `seq`
   constraint (`examples/07-custom-store.mjs`). `AuditChain.open` refuses to
   extend a chain that does not verify (`src/chain.ts:78`).

6. **Truncation is handled by checkpoints held outside the log, not by the
   chain.** A shortened chain is still internally valid, so `checkpoint()`
   produces `{seq, hash, count, ts, mac?}` for the caller to store elsewhere;
   the verifier validates its shape (`src/verify.ts:86`, a malformed checkpoint
   is an issue, never ignored), its MAC (`src/verify.ts:219`), and the record at
   its `seq` (`src/verify.ts:359`). Tradeoff: the guarantee depends on the
   caller publishing checkpoints somewhere the writer cannot rewrite; the README
   threat model states what is and is not detected without one.

7. **Everything fails closed.** Unparseable lines become `UnreadableRecord`
   and are reported in place (`src/stores/jsonl.ts`), a throwing source is an
   issue (`src/verify.ts:428`), a record that cannot be canonicalised is
   `malformed`, and there is no "legacy row" skip. Caller-supplied options
   are validated rather than narrowed: a bad segment anchor throws
   (`src/verify.ts:111`), and `digestEquals` (`src/hash.ts:46`) returns false
   instead of throwing on equal-length strings of different byte length.

## Build, test, verify

```sh
npm ci                # also builds dist/ via the prepare script
npm run lint          # ESLint: the shared rule set plus typescript-eslint strictTypeChecked, zero warnings
npm run typecheck     # tsc --noEmit: strict, exactOptionalPropertyTypes, noUnusedLocals/Parameters, noImplicitReturns
npm test              # builds, then every vitest suite with the coverage floors in vitest.config.ts
npm run examples      # runs examples/01..10 against dist/, each asserts its output
npm run mutate        # StrykerJS over src/ (weekly in CI); breaks below 85% (measured 98.25%)
```

CI (`.github/workflows/aisdlc.yml`) runs these on Linux, macOS and Windows at Node 24.19.0, and `npm test` plus the
examples at Node 22.23.5. The full command table is in [docs/ENGINEERING.md](docs/ENGINEERING.md#commands).

Where each README claim is checked:

| Claim | Evidence |
| --- | --- |
| Detects edit, delete, reorder, replay, truncation | `test/verify.test.ts`; `test/tamper.property.test.ts` checks every position and chain length; `examples/03-detect-tampering.mjs` prints the issue kinds shown in the README |
| Canonical form, RFC 8785 equivalence, pinned v1 digests | `test/canonical.test.ts` (rules, JCS vectors, fast-check properties, known-answer hashes) |
| Keyed chains resist re-forging without the key | `test/verify.test.ts` ("re-forged chain cannot pass with the key"), property test "re-forging a keyed chain", `examples/04-keyed-hmac.mjs` |
| Checkpoint catches truncation and rewrites; forged/unsigned/malformed checkpoints rejected | `test/verify.test.ts` "truncation is detected" block, `examples/05-jsonl-checkpoint.mjs` |
| Writer never forks, stops after a failed write, refuses a broken chain, keeps time monotonic | `test/chain.test.ts` "AuditChain writer" block |
| Each legacy bug | `test/legacy-bugs.test.ts`, one `describe` per bug (1-8) |
| CLI exit codes 0 / 1 / 2, inapplicable flags rejected | `test/cli.test.ts`, `examples/10-cli.mjs` |
| Invalid segment anchors throw | `test/verify.test.ts` "segments (archived prefix)" block |
| Torn final line blocks reopening | `test/chain.test.ts` "JsonlStore" block |
| Streaming verification of a large log | `examples/08-streaming-verify.mjs` (20,000 records through `ChainVerifier`) |
| README hash diagram and attack table | `examples/01-basic.mjs` (fixed clock, asserts the head hash), `examples/03-detect-tampering.mjs` (asserts each row's issue kinds) |

## Where the hard parts are

- `ChainVerifier.push` (`src/verify.ts:249`): ordering of the six checks, how
  state advances after a malformed or out-of-place record, and distinguishing
  `seq-gap` / `seq-regression` / `bad-start` / decision errors without
  buffering.
- Canonicalisation (`src/canonical.ts`): the `seen` set is the current ancestor
  path (`src/canonical.ts:107`), so shared references are allowed and only real
  cycles fail.
- Write ordering in `AuditChain` (`src/chain.ts:153`-`src/chain.ts:175`):
  tip, `seq` and time advance only after durable confirmation.

## Conventions

- TypeScript strict with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`; no `any`;
  non-null assertions only in tests. Option bags accept an explicit `undefined` for every optional field.
- Library code never prints. The CLI writes results to stdout and errors to
  stderr.
- Errors carry context (`seq`, line number, `cause`). Integrity problems are
  returned as `Issue`s, not thrown; programmer or I/O errors are thrown.
- Tests are offline and deterministic: fake clocks, temp directories, fixed
  fast-check seeds.
- Any change to `src/canonical.ts`, `src/hash.ts` or the record shape changes
  the on-disk format: bump `FORMAT_VERSION` and the known-answer vectors.

## Out of scope

- Multi-writer coordination; use a store with a unique `seq` constraint.
- Key management and rotation; the key is supplied by the caller.
- Publishing checkpoints (to a transparency log, ticket system, or signed
  commit); the library produces and checks them.
- Merkle proofs of inclusion for single records; verification is linear over
  the segment being checked.
- Repairing a log. A torn final line (crash mid-append) blocks writes until an
  operator removes it; automatic repair would look exactly like tampering.
- Database store implementations; `AuditStore` is two methods, and
  `examples/07-custom-store.mjs` shows the contract.
- Very deeply nested payloads: canonicalisation is recursive, so input nested
  thousands of levels deep is rejected with a stack-overflow error rather than
  hashed (it is still never written, and the verifier reports it as `malformed`).
