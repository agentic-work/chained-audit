# Security

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button on this repository
(Security tab), or by email to contact@gnomus.ai. Do not open a public issue for a security problem.

The part most worth attacking is the verifier, `src/verify.ts`, with the canonical form it hashes
(`src/canonical.ts`, `src/hash.ts`): it reads logs that an attacker may have edited, and a log it wrongly calls
intact is the failure that matters. Its rules are pinned by tests in `test/verify.test.ts`,
`test/tamper.property.test.ts`, `test/canonical.test.ts` and `test/legacy-bugs.test.ts`. The CLI (`src/cli.ts`)
prints record contents and checkpoint-file errors to a terminal; its escaping of control characters is pinned by
`test/cli.test.ts`.

What the chain does and does not detect, with and without a key and a checkpoint, is the threat model in
[README.md](README.md#threat-model). A finding that the library behaves as that table says (for example, that an
unkeyed chain can be re-hashed end to end) is documented behaviour, not a vulnerability.

Only the latest commit on `main` is supported. A fix lands with the test that reproduced the problem.
