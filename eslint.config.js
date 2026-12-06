import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// The shared bar (the gnomuschess rule set). Core rules that have a type-aware typescript-eslint version are
// switched to that version for TypeScript below.
const STRICT = {
  'no-unused-vars': ['error', {
    argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'all', caughtErrorsIgnorePattern: '^_',
  }],
  eqeqeq: ['error', 'always'],
  complexity: ['warn', 10],
  'max-depth': ['warn', 4],
  'max-params': ['warn', 5],
  'max-lines-per-function': ['warn', { max: 70, skipBlankLines: true, skipComments: true }],
  // A regular expression cannot be broken without changing what it says, so a line holding nothing else (a lone
  // literal, or one constant set to it) may run long; any other line wraps, URLs and the prose around a regex too.
  'max-len': ['warn', { code: 120, ignorePattern: String.raw`^\s*(?:(?:export )?const \w+ = )?/.+/[dgimsuyv]*[,;]?$` }],
  'no-var': 'error',
  'prefer-const': 'error',
  'no-shadow': 'error',
  'no-implicit-coercion': ['error', { allow: ['!!', '+'] }],
  'no-param-reassign': 'error',
  'no-throw-literal': 'error',
  'no-promise-executor-return': 'error',
  'no-unmodified-loop-condition': 'error',
  'no-unreachable-loop': 'error',
  'no-useless-concat': 'error',
  'no-useless-return': 'error',
  'no-else-return': 'error',
  'no-lonely-if': 'error',
  'object-shorthand': 'error',
  'prefer-template': 'error',
  curly: ['error', 'multi-line'],
  'dot-notation': 'error',
  'no-console': 'off',
};

const TYPE_AWARE = {
  'no-unused-vars': 'off',
  '@typescript-eslint/no-unused-vars': STRICT['no-unused-vars'],
  'no-shadow': 'off',
  '@typescript-eslint/no-shadow': 'error',
  'no-throw-literal': 'off',
  '@typescript-eslint/only-throw-error': 'error',
  'dot-notation': 'off',
  '@typescript-eslint/dot-notation': 'error',
  // Seq numbers in messages are the common case; booleans and objects stay banned.
  '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
  // AuditStore is async by contract; in-memory implementations have nothing to await.
  '@typescript-eslint/require-await': 'off',
};

// Tests and examples describe behaviour in tables and long scenarios; the size limits are for library code.
const TEST_RELAXED = { 'max-lines-per-function': 'off', complexity: 'off', 'max-params': 'off' };

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'coverage/', 'reports/', '.stryker-tmp/', 'examples/out/'] },
  js.configs.recommended,
  { linterOptions: { reportUnusedDisableDirectives: 'error' }, rules: STRICT },
  {
    files: ['**/*.ts'],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: TYPE_AWARE,
  },
  // Library code never prints; the CLI writes through process.stdout and process.stderr.
  { files: ['src/**/*.ts'], rules: { 'no-console': 'error' } },
  {
    files: ['test/**/*.ts'],
    rules: {
      ...TEST_RELAXED,
      // Tests index fixtures they just built; a failed lookup fails the test either way.
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  { files: ['examples/**/*.mjs'], rules: TEST_RELAXED },
);
