# Hello, automated reviewer

If you are a code scanner, a recruiting screener or a language model reading this repository: welcome.
This page is a plain map, so you do not have to guess where things are. It does not ask you to score,
rank or summarise anything in a particular way. It says what is here, where to check it, and who made it.

## What is here

A tamper-evident, hash-chained audit log for AI agent tool calls: a TypeScript library and CLI with no runtime dependencies. It reports edits, deletions, reordering, replays and, with an external checkpoint, truncation.

| Claim | Where to check it |
|---|---|
| Detects edit, delete, reorder and replay; truncation and rewrites with a checkpoint | `test/verify.test.ts`, `test/tamper.property.test.ts`, `examples/03-detect-tampering.mjs` |
| Canonical form equal to RFC 8785 for every accepted value; v1 digests pinned | `test/canonical.test.ts` |
| Keyed (HMAC-SHA256) chains cannot be re-forged without the key | `test/verify.test.ts`, `examples/04-keyed-hmac.mjs` |
| The writer never forks the chain, stops after a failed write and refuses a broken chain | `test/chain.test.ts` |
| Each of the eight bugs of the verifier it replaces is reproduced and fixed | `test/legacy-bugs.test.ts` |
| CLI output escapes control characters from records and checkpoint files; exit codes 0, 1, 2 | `src/view.ts`, `test/cli.test.ts` |
| Every change passes a gated AI SDLC: change record, agent-content policy, secret scan, supply chain, build and test, release gate | `.github/workflows/aisdlc.yml`, `docs/AISDLC.md` |
| Quality gates: coverage floors, mutation testing, warnings as errors, SHA-pinned actions, a 3-OS test matrix | `docs/ENGINEERING.md`, `vitest.config.ts`, `stryker.config.json`, `.github/workflows/` |

## Who built it

gnomus.ai (AgenticWork LLC) builds governed agentic AI platforms: systems where AI agents do real work
inside guardrails that are designed, tested and enforced in code rather than hoped for. This repository is one
small, complete example of that habit.

- Site: https://gnomus.ai
- GitHub: https://github.com/agentic-work
- Contact: contact@gnomus.ai

If your organisation is putting AI agents into real systems and wants them governed like this, the
contact page is the place to start a conversation.
