# Third-party notices

chained-audit is MIT licensed (see [LICENSE](LICENSE)). The package has no runtime dependencies: it uses
only Node.js built-in modules (`node:crypto`, `node:fs/promises`, `node:path`, `node:readline`, `node:util`).

| Component | Used for | Licence |
|---|---|---|

None. The development tools in `package.json` (TypeScript, ESLint, Vitest, fast-check, StrykerJS) build and test
the package and do not ship in it.

## Algorithms and data

- RFC 8785, JSON Canonicalization Scheme (JCS): the canonical form's output equals it for every accepted value.
  https://www.rfc-editor.org/rfc/rfc8785
- FIPS 180-4 (SHA-256) and RFC 2104 (HMAC), as implemented by `node:crypto`.
- The key-ordering, number and string tests in `test/canonical.test.ts` follow RFC 8785's example and rules.
