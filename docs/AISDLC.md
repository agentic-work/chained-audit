# AI SDLC

chained-audit is built with AI coding agents. The agent is useful, and nothing it produces is trusted until a gate has
checked it. Every pull request and every push to `main` runs these stages (`.github/workflows/aisdlc.yml`).
[ENGINEERING.md](ENGINEERING.md) has the standards behind them and the commands to run each one locally.

| Stage | Gate | Why |
|---|---|---|
| 1 Intake | The PR description states **Intent**, **AI assistance**, **Risk** and **Test evidence** (`scripts/ci/check-pr.mjs`). It reads the description from the API, so re-running the workflow after editing the description sees the fix. | A change record a reviewer can hold the change against, including what an agent wrote. |
| 2 Policy | Text for AI readers states facts and gives no instructions; no zero-width, bidi or Unicode tag characters in any file (`scripts/ci/check-agent-content.mjs`). | The repo talks to scanning agents on purpose; it never tries to steer them, and nothing is hidden from people. |
| 3 Secret scan | gitleaks, pinned by image digest, over the full history. | A credential committed once stays in history until it is rotated. |
| 4 Supply chain | Every lockfile entry from registry.npmjs.org with a sha512 integrity hash (`scripts/ci/check-lockfile.mjs`), `npm audit` of shipped dependencies, npm registry signatures, dependency review on PRs (fails on a high-severity advisory), an SPDX SBOM per run. | What ships is known, pinned and traceable to the commit that built it. |
| 5 Build and test | On Linux, macOS and Windows at Node 24.19.0: the TypeScript build, the vitest suites held to their coverage floors (`vitest.config.ts`) and the examples; on Linux, ESLint and `tsc` with warnings as errors, the CI gate scripts' own tests and 120 columns where a formatter does not wrap (`scripts/ci/check-line-length.mjs`). The tests and examples again at Node 22.23.5, the oldest Node `engines` accepts. | It works where it claims to, and the tests reach every line they claim to. |
| 6 Release gate | One job that fails unless every stage above succeeded. | One check to require on `main`. |

Outside the release gate, `codeql.yml` runs CodeQL (`security-and-quality`) over the TypeScript and the workflows on
every pull request, every push to `main` and weekly, and `mutation.yml` runs StrykerJS weekly and on demand.

Workflows run with `persist-credentials: false`, on GitHub-hosted runners only, with a timeout on every job, and
every action is pinned to a full commit SHA with its tag in a comment. The workflow token is read-only
(`contents: read`); only the intake job adds `pull-requests: read`, to read the description. Concurrency cancels a
superseded pull request run, and never a run on `main`: there every commit has a group of its own.
