# Contributing

Thanks for helping. The full standard is [docs/ENGINEERING.md](docs/ENGINEERING.md); this page is the short version.

## Set up

```sh
npm ci   # Node 24.19.0 (CI pins it; any Node 22 or newer runs the library)
```

The CI gate scripts in `scripts/ci/` need Node 24.

## Make a change

1. Write the failing test first, run it, and check it fails for the reason you expect.
2. Make it pass with the smallest change, then tidy with the tests green.
3. Fixing a bug? The test that reproduces it is part of the fix.
4. Run the checks for every area you touched:

```sh
npm run lint && npm run typecheck                          # ESLint (zero warnings) and tsc
npm test                                                   # build, then vitest with the coverage floors
npm run examples                                           # every example asserts its own output
node --test --test-timeout=30000 "scripts/ci/*.test.mjs"   # the CI gate scripts
node scripts/ci/check-agent-content.mjs                    # policy: facts only for AI readers, no hidden text
node scripts/ci/check-line-length.mjs                      # 120 columns where a formatter does not wrap
```

Each suite fails below its coverage floor. A line that cannot run in tests needs an inline exclusion with its
reason; keep them rare.

## Rules that are easy to miss

- Never call a real AI model or agent CLI from a test. Use fakes.
- No sleeps in tests, no dependence on test order, fixed seeds for anything random.
- Comments explain why, not what.
- Copyright lines read exactly `Copyright (c) 2026 AgenticWork LLC`; a manifest's author field reads
  `AgenticWork LLC`. Commits carry no co-author trailers.

## Open a pull request

Fill in the template: Intent, AI assistance, Risk and Test evidence are checked by CI, and a bug fix names its
regression test. Keep pull requests small; one behaviour per change reviews best. The **6 release gate** check
must be green before merge.

Security problems go through [SECURITY.md](SECURITY.md), not a public issue.
