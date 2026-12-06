// @ts-check
// The lockfile gate as a specification: each table row is one lockfile entry and the verdict the gate must reach.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { lockfileProblems } from './check-lockfile.mjs';

describe('check-lockfile: every package comes from the npm registry with sha512', () => {
  const good = { resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity: 'sha512-abc' };

  test('accepts registry packages, the project itself and workspace links', () => {
    const packages = { '': {}, 'node_modules/a': good, 'node_modules/w': { link: true } };
    assert.deepEqual(lockfileProblems({ packages }), []);
  });

  /** @type {Array<[string, object, string]>} */
  const bad = [
    ['a git dependency', { resolved: 'git+https://example.com/a.git' },
      'node_modules/a: resolved from git+https://example.com/a.git'],
    ['a package with no source', {}, 'node_modules/a: resolved from nowhere'],
    ['a sha1 integrity', { ...good, integrity: 'sha1-abc' }, 'node_modules/a: no sha512 integrity'],
  ];
  for (const [what, entry, problem] of bad) {
    test(`refuses ${what}`, () => {
      assert.deepEqual(lockfileProblems({ packages: { 'node_modules/a': entry } }), [problem]);
    });
  }
});
