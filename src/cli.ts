#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { AuditChain, ChainIntegrityError } from './chain.js';
import type { JsonValue } from './canonical.js';
import type { HashKey } from './hash.js';
import { JsonlStore } from './stores/jsonl.js';
import type { AuditRecord, Checkpoint } from './types.js';
import { parseCheckpoint, verifyRecordsAsync, type SegmentStart, type VerifyResult } from './verify.js';
import { escapeControl, foldDecisions } from './view.js';

const USAGE = `chained-audit: tamper-evident hash-chained audit log (JSON Lines)

usage:
  chained-audit verify     <log.jsonl> [--checkpoint cp.json] [--require-signed]
                                       [--start-seq N --start-prev HASH|null] [--json]
  chained-audit checkpoint <log.jsonl> [--out cp.json]
  chained-audit append     <log.jsonl> --data '<json>' [--pending]
  chained-audit decide     <log.jsonl> --seq N --outcome approved|denied|... [--by WHO]
  chained-audit show       <log.jsonl>

common options:
  --key-env NAME   read the HMAC key from environment variable NAME
                   (the key is never accepted on the command line)
  -h, --help       show this help

exit codes: 0 intact / done, 1 integrity failure, 2 usage or I/O error
`;

class UsageError extends Error {}

const COMMON_FLAGS = ['key-env', 'help'];

const DIGEST = /^[0-9a-f]{64}$/;

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'key-env': { type: 'string' },
      checkpoint: { type: 'string' },
      'require-signed': { type: 'boolean' },
      'start-seq': { type: 'string' },
      'start-prev': { type: 'string' },
      json: { type: 'boolean' },
      out: { type: 'string' },
      data: { type: 'string' },
      pending: { type: 'boolean' },
      seq: { type: 'string' },
      outcome: { type: 'string' },
      by: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
}

type Values = ReturnType<typeof parse>['values'];

/** What every command runs with: its flags, the log, and the key. */
interface Invocation {
  values: Values;
  store: JsonlStore;
  key: HashKey;
}

interface Command {
  /** Flags the command accepts beyond `--key-env` and `--help`; anything else is a usage error, never ignored. */
  flags: readonly string[];
  run: (invocation: Invocation) => Promise<number>;
}

/** Strict decimal seq: `Number()` alone would accept "", " 1", "1e3" and "0x10". */
function parseSeq(text: string | undefined, flag: string): number {
  if (text === undefined) throw new UsageError(`${flag} N is required`);
  const n = /^(0|[1-9][0-9]*)$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(n)) throw new UsageError(`${flag} must be a non-negative integer`);
  return n;
}

async function readCheckpoint(path: string): Promise<Checkpoint> {
  const text = await readFile(path, 'utf8');
  try {
    return parseCheckpoint(JSON.parse(text));
  } catch (err) {
    throw new UsageError(`checkpoint ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function keyFrom(name: string | undefined): HashKey {
  if (name === undefined) return undefined;
  const v = process.env[name];
  if (v === undefined || v === '') throw new UsageError(`environment variable ${name} is empty or unset`);
  return v;
}

/** The `--start-seq` / `--start-prev` anchor, or undefined when neither is given. */
function segmentStart(values: Values): SegmentStart | undefined {
  const prev = values['start-prev'];
  if ((values['start-seq'] === undefined) !== (prev === undefined)) {
    throw new UsageError('--start-seq and --start-prev must be given together');
  }
  if (prev === undefined) return undefined;
  if (prev !== 'null' && !DIGEST.test(prev)) {
    throw new UsageError('--start-prev must be a 64-character hex digest or null');
  }
  return { seq: parseSeq(values['start-seq'], '--start-seq'), prev: prev === 'null' ? null : prev };
}

function printResult(result: VerifyResult, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (result.ok) {
    const head = result.head.hash === null ? '' : ` ${result.head.hash.slice(0, 16)}...`;
    process.stdout.write(`INTACT  ${result.checked} record(s), head seq ${result.head.seq}${head}\n`);
    if (result.open.length > 0) {
      process.stdout.write(`        ${result.open.length} pending decision(s): seq ${result.open.join(', ')}\n`);
    }
    return;
  }
  const count = `${result.issues.length}${result.issuesTruncated ? '+' : ''}`;
  process.stdout.write(`BROKEN  ${result.checked} record(s) examined, ${count} issue(s)\n`);
  for (const i of result.issues) {
    const where = [i.seq === undefined ? '' : `seq ${i.seq}`, i.line === undefined ? '' : `line ${i.line}`]
      .filter((part) => part !== '')
      .join(', ');
    // Messages quote record fields, which are untrusted: escape control characters so a log cannot drive the
    // terminal.
    process.stdout.write(`${escapeControl(`  - ${i.kind}${where === '' ? '' : ` (${where})`}: ${i.message}`)}\n`);
  }
}

async function verifyCommand({ values, store, key }: Invocation): Promise<number> {
  const checkpoint = values.checkpoint === undefined ? undefined : await readCheckpoint(values.checkpoint);
  const result = await verifyRecordsAsync(store.read(), {
    key,
    checkpoint,
    start: segmentStart(values),
    requireSignedCheckpoint: values['require-signed'] ?? false,
  });
  printResult(result, values.json ?? false);
  return result.ok ? 0 : 1;
}

async function checkpointCommand({ values, store, key }: Invocation): Promise<number> {
  const chain = await AuditChain.open(store, { key });
  const cp = await chain.checkpoint();
  const text = `${JSON.stringify(cp, null, 2)}\n`;
  if (values.out !== undefined) await writeFile(values.out, text);
  else process.stdout.write(text);
  return 0;
}

async function appendCommand({ values, store, key }: Invocation): Promise<number> {
  if (values.data === undefined) throw new UsageError('append: --data is required');
  let data: JsonValue;
  try {
    data = JSON.parse(values.data) as JsonValue;
  } catch {
    throw new UsageError('append: --data is not valid JSON');
  }
  // Each invocation re-verifies the whole log before writing (O(n) per call).
  // That is the point of a one-shot CLI writer: it has no earlier state to
  // trust. Long-running agents keep one AuditChain open and pay it once.
  const chain = await AuditChain.open(store, { key });
  const r = await chain.append(data, { pending: values.pending ?? false });
  process.stdout.write(`${JSON.stringify(r)}\n`);
  return 0;
}

async function decideCommand({ values, store, key }: Invocation): Promise<number> {
  const seq = parseSeq(values.seq, 'decide: --seq');
  if (values.outcome === undefined || values.outcome === '') throw new UsageError('decide: --outcome is required');
  const chain = await AuditChain.open(store, { key });
  const r = await chain.decide(seq, values.outcome, values.by ?? null);
  process.stdout.write(`${JSON.stringify(r)}\n`);
  return 0;
}

async function showCommand({ store, key }: Invocation): Promise<number> {
  // Buffered on purpose: nothing may be printed until the whole log has verified.
  const records: unknown[] = [];
  for await (const r of store.read()) records.push(r);
  const result = await verifyRecordsAsync(records, { key });
  if (!result.ok) {
    printResult(result, false);
    return 1;
  }
  for (const e of foldDecisions(records as AuditRecord[])) {
    // Record fields are untrusted: escape control characters so a log cannot drive the terminal.
    const who = e.decidedBy ? ` by ${e.decidedBy}` : '';
    const line = `${String(e.seq).padStart(5)}  ${e.ts}  ${e.status.padEnd(9)}${who}  ${JSON.stringify(e.data)}`;
    process.stdout.write(`${escapeControl(line)}\n`);
  }
  return 0;
}

const COMMANDS: Readonly<Record<string, Command>> = {
  verify: { flags: ['checkpoint', 'require-signed', 'start-seq', 'start-prev', 'json'], run: verifyCommand },
  checkpoint: { flags: ['out'], run: checkpointCommand },
  append: { flags: ['data', 'pending'], run: appendCommand },
  decide: { flags: ['seq', 'outcome', 'by'], run: decideCommand },
  show: { flags: [], run: showCommand },
};

/** The command named on the command line and its log file, after checking the arguments fit it. */
function resolve(command: string, values: Values, rest: string[]): { cmd: Command; file: string } {
  const cmd = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (cmd === undefined) throw new UsageError(`unknown command ${JSON.stringify(command)}`);
  const stray = Object.keys(values).find((flag) => !cmd.flags.includes(flag) && !COMMON_FLAGS.includes(flag));
  if (stray !== undefined) throw new UsageError(`${command}: --${stray} does not apply to this command`);
  const [file, ...extra] = rest;
  if (file === undefined) throw new UsageError(`${command}: missing <log.jsonl>`);
  if (extra.length > 0) throw new UsageError(`${command}: unexpected argument ${JSON.stringify(extra[0])}`);
  return { cmd, file };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parse(argv);
  const [command, ...rest] = positionals;
  if (values.help === true || command === undefined) {
    process.stdout.write(USAGE);
    return values.help === true ? 0 : 2;
  }
  const { cmd, file } = resolve(command, values, rest);
  return cmd.run({ values, store: new JsonlStore(file), key: keyFrom(values['key-env']) });
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    if (err instanceof ChainIntegrityError) {
      printResult(err.result, false);
      process.stderr.write('refusing to write to a chain that does not verify\n');
      process.exitCode = 1;
      return;
    }
    // Messages can quote untrusted input (JSON.parse quotes the start of a bad checkpoint file).
    const msg = escapeControl(err instanceof Error ? err.message : String(err));
    process.stderr.write(`chained-audit: ${msg}\n`);
    const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
    if (err instanceof UsageError || (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS_'))) {
      process.stderr.write('run with --help for usage\n');
    }
    process.exitCode = 2;
  },
);
