import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

interface Run {
  code: number;
  out: string;
  err: string;
}

async function cli(args: string[], env: Record<string, string> = {}): Promise<Run> {
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
    return { code: 0, out: stdout, err: stderr };
  } catch (e) {
    const x = e as { code: number; stdout: string; stderr: string };
    return { code: x.code, out: x.stdout, err: x.stderr };
  }
}

// Runs the built CLI; `npm test` builds first (the pretest script). Each test starts up to eight Node child
// processes in a row, which can pass vitest's 5 s default on a slow or busy machine (Windows process start-up).
describe('CLI', { timeout: 30_000 }, () => {
  let dir: string;
  let log: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'chained-audit-cli-'));
    log = join(dir, 'audit.jsonl');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('appends, decides, checkpoints, verifies, and catches truncation', async () => {
    const env = { AUDIT_KEY: 'cli-test-key' };
    const k = ['--key-env', 'AUDIT_KEY'];
    expect((await cli(['append', log, '--data', '{"tool":"read","args":{}}', ...k], env)).code).toBe(0);
    expect((await cli(['append', log, '--data', '{"tool":"deploy","args":{}}', '--pending', ...k], env)).code).toBe(0);
    const decided = await cli(['decide', log, '--seq', '1', '--outcome', 'approved', '--by', 'alice', ...k], env);
    expect(decided.code).toBe(0);
    const cpPath = join(dir, 'cp.json');
    expect((await cli(['checkpoint', log, '--out', cpPath, ...k], env)).code).toBe(0);

    const ok = await cli(['verify', log, '--checkpoint', cpPath, '--require-signed', ...k], env);
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/^INTACT {2}3 record/);

    const shown = await cli(['show', log, ...k], env);
    expect(shown.out).toMatch(/approved\s+by alice/);

    const lines = (await readFile(log, 'utf8')).trimEnd().split('\n');
    await writeFile(log, `${lines.slice(0, 2).join('\n')}\n`);
    const bad = await cli(['verify', log, '--checkpoint', cpPath, ...k], env);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/truncated/);

    const refuse = await cli(['append', log, '--data', '{}', ...k], { AUDIT_KEY: 'wrong' });
    expect(refuse.code).toBe(1);
    expect(refuse.err).toMatch(/refusing/);
  });

  it.each([
    ['a missing log path', ['verify'], /missing <log\.jsonl>/],
    ['an unknown command', ['bogus', 'x.jsonl'], /unknown command "bogus"/],
    ['invalid --data', ['append', 'x.jsonl', '--data', 'not json'], /--data is not valid JSON/],
    [
      'an unset key variable',
      ['verify', 'x.jsonl', '--key-env', 'CHAINED_AUDIT_UNSET_VAR'],
      /CHAINED_AUDIT_UNSET_VAR is empty or unset/,
    ],
    ['an extra positional', ['verify', 'x.jsonl', 'extra'], /unexpected argument "extra"/],
    ['an unknown flag', ['verify', 'x.jsonl', '--no-such-flag'], /no-such-flag/],
    ['a flag of another command', ['verify', 'x.jsonl', '--pending'], /--pending does not apply/],
    ['--start-prev without --start-seq', ['verify', 'x.jsonl', '--start-prev', 'null'], /must be given together/],
    [
      'a non-decimal --start-seq',
      ['verify', 'x.jsonl', '--start-seq', '1e3', '--start-prev', 'null'],
      /--start-seq must be a non-negative integer/,
    ],
    [
      'a non-digest --start-prev',
      ['verify', 'x.jsonl', '--start-seq', '1', '--start-prev', 'abc'],
      /--start-prev must be a 64-character hex digest/,
    ],
    ...['', ' 1', '0x1', '1.5', '1e0'].map((seq): [string, string[], RegExp] => [
      `--seq ${JSON.stringify(seq)}`,
      ['decide', 'x.jsonl', '--seq', seq, '--outcome', 'approved'],
      /--seq must be a non-negative integer/,
    ]),
  ])('exits 2 with a usage message on %s', async (_name, args, message) => {
    const r = await cli(args);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(message);
  });

  it('exits 2 on a checkpoint file that is not a checkpoint, instead of ignoring it', async () => {
    const cpPath = join(dir, 'bad-cp.json');
    for (const text of ['null', '[]', '{"v":1}', '{oops']) {
      await writeFile(cpPath, text);
      const r = await cli(['verify', log, '--checkpoint', cpPath]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/checkpoint/);
    }
  });

  it('prints --help and exits 0', async () => {
    const r = await cli(['--help']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^chained-audit:/);
  });

  it('show neutralises terminal control sequences in outcome, by and data', async () => {
    const env = { AUDIT_KEY: 'cli-test-key' };
    const k = ['--key-env', 'AUDIT_KEY'];
    const evil = join(dir, 'evil.jsonl');
    // JSON.stringify escapes C0 but passes C1 (U+009B is the 8-bit CSI) through raw.
    expect((await cli(['append', evil, '--data', '{"tool":"x\u009b31m"}', '--pending', ...k], env)).code).toBe(0);
    const outcome = 'ok\u001b[31mRED\u001b]0;pwned\u0007';
    const by = 'mal\u001b]2;title\u009c\u0085lory\r';
    expect((await cli(['decide', evil, '--seq', '0', '--outcome', outcome, '--by', by, ...k], env)).code).toBe(0);
    const shown = await cli(['show', evil, ...k], env);
    expect(shown.code).toBe(0);
    const lines = shown.out.split('\n');
    expect(lines.pop()).toBe('');
    expect(lines).toHaveLength(1);
    // eslint-disable-next-line no-control-regex
    expect(lines[0]).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(lines[0]).toMatch(/RED/);
    expect(lines[0]).toMatch(/lory/);
  });

  it('verify and a refused append neutralise terminal control sequences in issue messages', async () => {
    const forged = join(dir, 'forged.jsonl');
    const base = { seq: 0, ts: '2026-01-01T00:00:00.000Z', prev: null, hash: 'a'.repeat(64) };
    // Each lands in a message through JSON.stringify, which escapes C0 but passes C1 (U+009B is the 8-bit CSI) raw.
    const records = [
      { ...base, v: '\u009b2J', type: 'entry', data: {} },
      { ...base, v: 1, type: 'x\u009b31m', data: {} },
      { ...base, v: 1, type: 'entry', data: {}, '\u009b]0;pwned\u009c': 1 },
    ];
    await writeFile(forged, records.map((r) => `${JSON.stringify(r)}\n`).join(''));

    const verified = await cli(['verify', forged]);
    const refused = await cli(['append', forged, '--data', '{}']);

    for (const r of [verified, refused]) {
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/^BROKEN/);
      expect(r.out).toMatch(/\\u009b/);
      // eslint-disable-next-line no-control-regex
      expect(r.out.replaceAll('\n', '')).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    }
  });

  it('verify neutralises terminal control sequences that a checkpoint file puts in its error', async () => {
    const cpPath = join(dir, 'evil-cp.json');
    // JSON.parse quotes the start of the bad text in its message, raw.
    await writeFile(cpPath, 'x\u009b2J\u001b]0;pwned\u0007');

    const r = await cli(['verify', log, '--checkpoint', cpPath]);

    expect(r.code).toBe(2);
    expect(r.err).toMatch(/checkpoint .*\\u009b2J/);
    // eslint-disable-next-line no-control-regex
    expect(r.err.replaceAll('\n', '')).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });
});
