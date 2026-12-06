# Engineering standards

This is the bar every change to chained-audit is held to, the workflow used to meet it, and the CI gates that
enforce it. [AISDLC.md](AISDLC.md) describes the same pipeline from the point of view of change control.

## Standards

**The contracts come first.**

| Contract | Defined in | Pinned by |
|---|---|---|
| The v1 on-disk format: canonical JSON (RFC 8785 output for every accepted value), the domain tag, the record shape | `src/canonical.ts`, `src/hash.ts`, `src/types.ts` (`FORMAT_VERSION`) | the known-answer digests, JCS vectors and fast-check properties in `test/canonical.test.ts` |
| Every edit, deletion, insertion, replay, reorder and back-dating is reported; with a checkpoint, truncation and rewrites too | `ChainVerifier` in `src/verify.ts` | `test/verify.test.ts`, `test/tamper.property.test.ts` (every position and length, fixed seeds), `examples/03-detect-tampering.mjs` |
| The eight bugs of the verifier this replaces stay fixed | `src/verify.ts` | `test/legacy-bugs.test.ts`, one `describe` per bug |
| The writer never forks the chain, stops after a failed write and refuses to extend a chain that does not verify | `AuditChain` in `src/chain.ts` | `test/chain.test.ts` |
| Log files are hostile input: an unparseable line or a throwing source is an issue, never a skip | `src/stores/jsonl.ts`, `verifyRecordsAsync` in `src/verify.ts` | `test/verify.test.ts`, `test/chain.test.ts` ("JsonlStore") |
| CLI exit codes (0 intact or done, 1 integrity failure, 2 usage or I/O error) and inapplicable flags rejected | `src/cli.ts` | `test/cli.test.ts`, `examples/10-cli.mjs` |
| A log cannot drive the terminal: every human-readable line `verify`, `show` and a refused write print, and every error message, has its C0 and C1 control characters escaped | `escapeControl` in `src/view.ts`, its calls in `src/cli.ts` | `test/cli.test.ts` (the three "neutralise terminal control sequences" tests) |

The README's **Threat model** section states what each mode does not detect.

**Warnings are errors, everywhere.**

| Language | Gate |
|---|---|
| TypeScript (Node) | `tsc` with `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUncheckedSideEffectImports`, `isolatedModules`, `verbatimModuleSyntax`, `allowUnreachableCode: false`, `allowUnusedLabels: false`; ESLint `strictTypeChecked` + `stylisticTypeChecked` plus the bar rules in `eslint.config.js` (complexity 10, depth 4, 5 parameters, 70-line functions, `max-len` 120, `eqeqeq`, `no-shadow`, `no-param-reassign`, ...) with `--max-warnings=0` and unused disable directives as errors |
| Examples (JavaScript) | ESLint `recommended` plus the bar rules, `--max-warnings=0` |
| CI gate scripts (JavaScript) | `node --test` of `scripts/ci/*.test.mjs`; `// @ts-check` in every script; ESLint `recommended` plus the bar rules |

TypeScript and JavaScript are held to 120 columns by ESLint `max-len`, which exempts only a line holding nothing but
a regular expression. The 120-column limit for languages whose formatter does not wrap (C#, Go, C++, Rust, Swift) is
`scripts/ci/check-line-length.mjs`; this repository has none, so it checks zero files.

A warning is fixed at its cause. These are all the suppressions, each with its reason next to it:

| Where | Rule | Setting | Reason |
|---|---|---|---|
| `eslint.config.js` | `@typescript-eslint/require-await` | off | `AuditStore` is async by contract; the in-memory store has nothing to await |
| `eslint.config.js` | `@typescript-eslint/restrict-template-expressions` | numbers allowed | `seq` numbers in messages are the common case; booleans and objects stay banned |
| `eslint.config.js` | `@typescript-eslint/no-non-null-assertion` | off in `test/` | a failed lookup of a fixture the test just built fails the test either way |
| `eslint.config.js` | `complexity`, `max-lines-per-function`, `max-params` | off in `test/` and `examples/` | tables and long scenarios; the size limits are for library code |
| `src/view.ts`, `test/cli.test.ts` | `no-control-regex` | next line | the regular expression exists to match control characters |
| `test/canonical.test.ts`, `test/chain.test.ts` | `no-sparse-arrays` | block / next line | the test feeds a sparse array to prove it is rejected |

**Coverage floors are hard gates.** A run below its floor fails CI.

| Code | Floor | Tool |
|---|---|---|
| `src/` except `src/cli.ts` | 100% statements, branches, functions and lines | vitest with `@vitest/coverage-v8`, thresholds in `vitest.config.ts` |
| `src/` except `src/cli.ts`, `src/index.ts` and `src/types.ts` | 85% mutation score | StrykerJS, `break` in `stryker.config.json`; fails `mutation.yml` (weekly and on demand) |

`src/index.ts` holds only re-exports, so the coverage report lists it with 0 of 0 statements; it adds nothing to
the totals.

Code that cannot run in a given test environment is excluded, each exclusion with its reason. These are all of
them:

| Where | Pragma | Reason |
|---|---|---|
| `src/cli.ts` | `coverage.exclude` in `vitest.config.ts` | `test/cli.test.ts` runs `dist/cli.js` in child processes, which in-process v8 coverage does not see |

There are no inline `v8 ignore` pragmas: the tests reach every statement and branch in scope.

**Tests are specifications.** A test name states one behaviour. Arrange, act, assert. Tables where the behaviour
is a table. No sleeps for ordering, no dependence on test order, fixed seeds for every random source (each
fast-check property in `test/tamper.property.test.ts` and `test/canonical.test.ts` runs with a fixed `seed`).
Tests are offline: fake clocks, temporary directories, in-memory stores.

**A test must be able to fail.** A new test is seen failing first, against missing behaviour or a deliberately
broken implementation. Mutation testing checks the same thing at scale.

**Code reads as if one careful person wrote it.** Names say what a thing is. Functions do one job. Comments
explain why, an invariant or a non-obvious decision, never what the next line does. No dead code, no speculative
abstraction. Errors are handled where they cross a boundary and never swallowed; a magic number gets a named
constant. Library code never prints; integrity problems are returned as issues, programmer and I/O errors are
thrown.

## Workflow: red, green, refactor

1. **Red.** Write the test that states the behaviour, or that reproduces the bug. Run it and read the failure: it
   must fail for the reason you expect.
2. **Green.** Make the smallest change that passes it. Run the whole suite.
3. **Refactor.** Improve names and structure with every test green. A refactor changes no observable behaviour.
4. **Prove the test.** Break the code you just wrote (flip a comparison, drop a branch) and watch the test fail,
   or run the mutation tool.

Every bug fix lands with the regression test that reproduced it.

## Commands

From the repository root, POSIX shell. CI runs the same commands (`.github/workflows/aisdlc.yml`).

| Language | Tests and coverage floor | Lint and types | Mutation |
|---|---|---|---|
| TypeScript (Node) | `npm test` (builds, then vitest with the floors); `npm run examples` | `npm run lint`; `npm run typecheck` | `npm run mutate` (StrykerJS, `stryker.config.json`; breaks below 85%) |
| CI gate scripts | `node --test --test-timeout=30000 "scripts/ci/*.test.mjs"` | `node scripts/ci/check-agent-content.mjs`; `node scripts/ci/check-line-length.mjs`; `node scripts/ci/check-lockfile.mjs` | none |

`npm ci` builds `dist/` through the `prepare` script. The mutation run excludes `src/cli.ts` (tested out of
process), `src/index.ts` (re-exports) and `src/types.ts` (types and one constant).

## Gates

`aisdlc.yml` runs on every pull request and every push to `main`. Its last job, **6 release gate**, fails unless
every stage passed, so it is the one check to require on `main`.

| Stage | Job | What fails it |
|---|---|---|
| 1 intake | `1 intake (change record)` | PR description without Intent, AI assistance, Risk or Test evidence |
| 2 policy | `2 policy (agent content + hidden text)` | instructions aimed at AI readers; hidden or bidi characters; a missing AI-facing file |
| 3 secret scan | `3 secret scan` | a secret anywhere in history (gitleaks) |
| 4 supply chain | `4 supply chain` | a lockfile entry not from registry.npmjs.org or without a sha512 integrity hash; a high or critical advisory in shipped dependencies; a package without a valid registry signature; a high-severity dependency added in a PR |
| 5 build and test | `5 build and test (ubuntu-latest, macos-latest, windows-latest)`, `5 build and test (Node 22 floor)` | on any OS at Node 24.19.0 or on Linux at Node 22.23.5: a failed build, test or example, a coverage floor missed; on Linux: an ESLint or `tsc` finding, a gate script test failing, a line over 120 columns |
| 6 release gate | `6 release gate` | any stage above that did not succeed |

Beside the gates: `codeql.yml` (CodeQL `security-and-quality` on the TypeScript and the workflows: every pull
request, `main`, weekly) and `mutation.yml` (StrykerJS, weekly and on demand).

Every checkout uses `persist-credentials: false`, every job has a timeout, and the workflow token is read-only.
Every action is pinned to a full commit SHA with its tag in a comment, and the gitleaks image is pinned by digest.

## Repo-specific additions

These files differ from the shared template on purpose:

- **`.gitignore`** adds `examples/out/`, under "files the examples write", so output an example writes inside the
  repository is never committed; `stryker.config.json` ignores the same path when it copies the repository into its
  sandbox. No example writes there today: `05-jsonl-checkpoint.mjs` and `10-cli.mjs` each write to a fresh
  directory under `os.tmpdir()` and remove it.
- **`scripts/ci/check-lockfile.mjs`** and **`scripts/ci/check-lockfile.test.mjs`** are not in the template. Stage 4
  runs the check: every lockfile entry resolves from registry.npmjs.org with a sha512 integrity hash. The other
  gate scripts are the template's, byte for byte.

`.editorconfig`, `.gitattributes`, `.github/CODEOWNERS` and `.github/pull_request_template.md` are the template's,
unchanged.

## Gaps

What this repository does not do yet, stated so nobody has to discover it:

- **15 of 856 mutants survive (98.25%).** Each one leaves behaviour unchanged, so no test can kill it:
  - `src/hash.ts`, the four `'utf8'` arguments to `update` and `Buffer.from`: given a string and no encoding,
    Node uses UTF-8.
  - `src/stores/jsonl.ts`, `{ encoding: 'utf8' }` on the read stream (two mutants): readline decodes `Buffer`
    chunks as UTF-8 itself.
  - `src/stores/jsonl.ts`, the `finally` block of `read` emptied, or only its `lines.close()` removed: on Node
    24.19.0, ending the readline iterator early already closes the file. `stream.destroy()` is the call that
    matters once `lines.close()` has run; removing it leaves the file open, and "closes the file when the reader
    stops early" (`test/chain.test.ts`) fails.
  - `src/canonical.ts`, `typeof input === 'object'` in `walk` made always true: a string, number or boolean has no
    `toJSON` method, so the extra lookup finds nothing.
  - `src/chain.ts`, `cp.mac === undefined` in `verifyCheckpoint` made always false: `digestEquals` returns false
    for a missing MAC anyway.
  - `src/verify.ts`, `typeof v !== 'string'` in `isCanonicalTimestamp` dropped: `toISOString()` returns a string,
    which never strictly equals a value that is not one.
  - `src/verify.ts`, the two conditional spreads in `reportMalformed` made unconditional: `report` drops
    locators whose value is `undefined`.
  - `src/verify.ts`, `t >= this.lastTime` in `advance` made `>`: two canonical timestamps that parse to the same
    millisecond are the same string, so `latestTs` gets the same value.
  - `src/verify.ts`, `this.highestSeq < cp.seq` in `finish` made `<=`: `highestSeq` can only reach `cp.seq`
    through a well-formed record at that seq, which sets `checkpointSeen` and skips the branch.
- **The CLI has no line coverage figure.** `src/cli.ts` runs only in child processes, so it is excluded from the
  floors and from mutation; `test/cli.test.ts` and `examples/10-cli.mjs` test it end to end.
- **Only C0 and C1 controls are escaped.** `escapeControl` leaves bidi overrides and zero-width characters in
  record contents as they are, so `show` can display text in a misleading order; it cannot move the cursor or
  change the terminal.
- **The Node 22 floor runs only in CI.** Local runs use the pinned Node 24.19.0.

## Owner steps

These need repository or account settings, so they are not in the workflows:

- **GitHub Actions must be able to run.** CI runs on GitHub-hosted runners only. If the account's Actions are
  blocked (a billing problem or a spending limit of zero), restore billing or raise the limit under
  Settings > Billing; no workflow change works around it.
- **Require `6 release gate`** on `main` in a ruleset, and block force pushes.
- **Private vulnerability reporting**: turn it on under Settings > Security, so the button SECURITY.md names exists.
- **Code scanning**: CodeQL results upload to the Security tab; it must be enabled for the repository (public
  repositories have it).
- **OpenSSF Scorecard.** If `ossf/scorecard-action` is not on the action allowlist, allow it at a pinned SHA and
  run it weekly with `publish_results: true` and `security-events: write`.
- **Dependabot version updates** need a `.github/dependabot.yml` for the `npm` ecosystem and github-actions.
- **OpenSSF Best Practices badge**: apply at bestpractices.dev.
