// The bundled CLI, driven from Node so it runs the same on every OS.
// Shell equivalent:
//   export AUDIT_KEY=...            # from your secret store, never on the command line
//   chained-audit append audit.jsonl --data '{"tool":"read","args":{}}' --key-env AUDIT_KEY
//   chained-audit append audit.jsonl --data '{"tool":"deploy","args":{}}' --pending --key-env AUDIT_KEY
//   chained-audit decide audit.jsonl --seq 1 --outcome approved --by alice --key-env AUDIT_KEY
//   chained-audit checkpoint audit.jsonl --out cp.json --key-env AUDIT_KEY
//   chained-audit verify audit.jsonl --checkpoint cp.json --require-signed --key-env AUDIT_KEY
//   chained-audit show audit.jsonl --key-env AUDIT_KEY
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'chained-audit-cli-'));
const log = join(dir, 'audit.jsonl');
const env = { ...process.env, AUDIT_KEY: 'example-only-key' };
const cli = (...args) =>
  execFileSync(process.execPath, [cliPath, ...args, '--key-env', 'AUDIT_KEY'], { env, encoding: 'utf8' });

try {
  cli('append', log, '--data', '{"tool":"read","args":{}}');
  cli('append', log, '--data', '{"tool":"deploy","args":{}}', '--pending');
  cli('decide', log, '--seq', '1', '--outcome', 'approved', '--by', 'alice');
  cli('checkpoint', log, '--out', join(dir, 'cp.json'));
  const out = cli('verify', log, '--checkpoint', join(dir, 'cp.json'), '--require-signed');
  process.stdout.write(out);
  process.stdout.write(cli('show', log));
  assert.match(out, /^INTACT/);
} finally {
  await rm(dir, { recursive: true, force: true });
}
