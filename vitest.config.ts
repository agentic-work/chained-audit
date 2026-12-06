import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // The CLI runs as a child process (test/cli.test.ts spawns dist/cli.js), which in-process v8 coverage does
      // not see; docs/ENGINEERING.md lists it under Gaps.
      exclude: ['src/cli.ts'],
      reporter: ['text', 'json-summary'],
      // Everything in scope is covered, so any statement, branch, function or line left untested fails the run.
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
