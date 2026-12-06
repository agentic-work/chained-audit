import { CanonicalizationError } from './canonical.js';
import { checkpointMac, digestEquals, recordHash, type HashKey } from './hash.js';
import { UnreadableRecord } from './stores/store.js';
import { FORMAT_VERSION, type AuditRecord, type Checkpoint, type Issue } from './types.js';

export interface VerifyOptions {
  /** The key the chain was written with, if any. */
  key?: HashKey;
  /**
   * A checkpoint taken earlier and stored out of the writer's reach. Detects
   * truncation (records cut off the end) and wholesale rewrites, which a hash
   * chain on its own cannot: a shortened chain is still a valid chain. A
   * malformed checkpoint is reported as an issue, never ignored.
   */
  checkpoint?: Checkpoint | undefined;
  /** Reject a checkpoint that carries no MAC. Only meaningful with `key`. */
  requireSignedCheckpoint?: boolean | undefined;
  /**
   * Verify a segment that does not begin at genesis (e.g. after older records
   * were archived): the first record must have this `seq` and `prev`. Without
   * it the first record must be seq 0 with `prev: null`, so deleting records
   * from the front is detected. `open` lists pending entries from before the
   * anchor that were still undecided there, so their decisions inside the
   * segment are accepted (once) instead of reported as orphans.
   */
  start?: SegmentStart | undefined;
  /** Stop listing issues after this many (`ok` is still false). Default 100. */
  maxIssues?: number | undefined;
}

export interface SegmentStart {
  seq: number;
  prev: string | null;
  open?: number[] | undefined;
}

export interface VerifyResult {
  /** True only when every record verified and no issue was found. */
  ok: boolean;
  /** Number of records examined. */
  checked: number;
  /** The last record examined (seq -1 / hash null when empty). */
  head: { seq: number; hash: string | null; count: number };
  /** Seqs of pending entries that have no decision yet. */
  open: number[];
  /** Latest `ts` among well-formed records, or null. The writer resumes from it so time never runs backwards. */
  latestTs: string | null;
  issues: Issue[];
  /** True when more issues existed than `maxIssues` allowed to be listed. */
  issuesTruncated: boolean;
}

const HEX64 = /^[0-9a-f]{64}$/;
const BASE_KEYS = ['v', 'seq', 'ts', 'prev', 'hash', 'type'];
const ENTRY_KEYS = new Set([...BASE_KEYS, 'pending', 'data']);
const DECISION_KEYS = new Set([...BASE_KEYS, 'decides', 'outcome', 'by']);

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Accept only the exact form `Date.prototype.toISOString` produces. `Date.parse`
 * alone also takes "2026-01-01" or "Jan 1 2026", and a timestamp with several
 * spellings is one more field an editor can change without changing its meaning.
 */
function isCanonicalTimestamp(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v;
}

function isDigest(v: unknown): v is string {
  return typeof v === 'string' && HEX64.test(v);
}

/** Why the checkpoint's seq, count and hash do not describe one chain head, or null when they do. */
function checkpointHeadProblem(cp: Record<string, unknown>): string | null {
  if (!Number.isSafeInteger(cp.seq) || (cp.seq as number) < -1) return 'checkpoint seq is not an integer >= -1';
  if (cp.count !== (cp.seq as number) + 1) return 'checkpoint count is not seq + 1';
  if (cp.seq === -1 ? cp.hash !== null : !isDigest(cp.hash)) return 'checkpoint hash does not match its seq';
  return null;
}

/** Why `cp` is not a usable checkpoint, or null when it is one. */
export function checkpointProblem(cp: unknown): string | null {
  if (!isObject(cp)) return 'checkpoint is not an object';
  if (cp.v !== FORMAT_VERSION) return 'unsupported checkpoint version';
  const head = checkpointHeadProblem(cp);
  if (head !== null) return head;
  if (!isCanonicalTimestamp(cp.ts)) return 'checkpoint ts is not an ISO-8601 UTC timestamp';
  if (cp.mac !== undefined && !isDigest(cp.mac)) return 'checkpoint mac is not a hex digest';
  return null;
}

/**
 * Validate untrusted input (e.g. a checkpoint file) as a `Checkpoint`.
 * Throws `TypeError` naming the first problem.
 */
export function parseCheckpoint(value: unknown): Checkpoint {
  const problem = checkpointProblem(value);
  if (problem !== null) throw new TypeError(problem);
  return value as Checkpoint;
}

/**
 * Start anchors come from the caller (often from a CLI flag or a config file),
 * so a bad one is a usage error: it throws rather than being silently narrowed
 * into an anchor the caller did not ask for.
 */
function validateStart(start: SegmentStart): void {
  if (!Number.isSafeInteger(start.seq) || start.seq < 0) {
    throw new TypeError('start.seq must be a non-negative integer');
  }
  if (start.seq === 0 ? start.prev !== null : !isDigest(start.prev)) {
    throw new TypeError('start.prev must be null for seq 0 and a hex digest otherwise');
  }
  for (const s of start.open ?? []) {
    if (!Number.isSafeInteger(s) || s < 0 || s >= start.seq) {
      throw new TypeError(`start.open entry ${String(s)} is not an earlier seq than start.seq ${start.seq}`);
    }
  }
}

/** Problems in the fields every record carries. */
function baseProblem(r: Record<string, unknown>): string | null {
  if (r.v !== FORMAT_VERSION) return `unsupported format version ${JSON.stringify(r.v)}`;
  if (!Number.isSafeInteger(r.seq) || (r.seq as number) < 0) return 'seq is not a non-negative integer';
  if (!isCanonicalTimestamp(r.ts)) return 'ts is not an ISO-8601 UTC timestamp';
  if (r.prev !== null && !isDigest(r.prev)) return 'prev is not a hex digest or null';
  if (!isDigest(r.hash)) return 'hash is missing or not a hex digest';
  return null;
}

function entryProblem(r: Record<string, unknown>): string | null {
  if (r.pending !== undefined && r.pending !== true) return 'pending must be true or absent';
  if (!('data' in r) || r.data === undefined) return 'data is missing';
  return null;
}

function decisionProblem(r: Record<string, unknown>): string | null {
  if (!Number.isSafeInteger(r.decides) || (r.decides as number) < 0) return 'decides is not a non-negative integer';
  if (typeof r.outcome !== 'string' || r.outcome.length === 0) return 'outcome is empty';
  if (r.by !== null && typeof r.by !== 'string') return 'by is not a string or null';
  return null;
}

interface RecordType {
  /** Every field the type may carry. */
  keys: Set<string>;
  /** Problems in the type's own fields. */
  problem: (r: Record<string, unknown>) => string | null;
}

const RECORD_TYPES = new Map<unknown, RecordType>([
  ['entry', { keys: ENTRY_KEYS, problem: entryProblem }],
  ['decision', { keys: DECISION_KEYS, problem: decisionProblem }],
]);

function shapeProblem(r: unknown): string | null {
  if (!isObject(r)) return 'record is not an object';
  const base = baseProblem(r);
  if (base !== null) return base;
  const type = RECORD_TYPES.get(r.type);
  if (type === undefined) return `unknown record type ${JSON.stringify(r.type)}`;
  const own = type.problem(r);
  if (own !== null) return own;
  const unexpected = Object.keys(r).find((k) => !type.keys.has(k));
  return unexpected === undefined ? null : `unexpected field ${JSON.stringify(unexpected)}`;
}

/**
 * Incremental verifier. Feed records in stored order with `push`, then call
 * `finish`. Use it directly for a stream too large to hold in memory;
 * `verifyRecords` / `verifyRecordsAsync` wrap it for the common cases.
 *
 * Every rule fails closed: a record that cannot be checked is reported, never
 * skipped. There is no "legacy / un-chained record" escape hatch: blanking a
 * record's hash is reported as `malformed`, not ignored.
 */
export class ChainVerifier {
  private readonly key: HashKey;
  private readonly maxIssues: number;
  private readonly checkpoint: Checkpoint | undefined;
  private readonly firstSeq: number;
  private readonly issues: Issue[] = [];
  private issueCount = 0;
  private index = 0;
  /** Seq the next record must carry. */
  private expectedSeq: number;
  /** `prev` the next record must carry; `undefined` = unknown (after a malformed record). */
  private expectedPrev: string | null | undefined;
  private lastTime = Number.NEGATIVE_INFINITY;
  private latestTs: string | null = null;
  private lastSeq: number;
  private lastHash: string | null = null;
  private highestSeq: number;
  private checkpointSeen = false;
  private finished = false;
  /** Pending entries: seq -> decided yet? */
  private readonly pending = new Map<number, boolean>();

  /** Throws `TypeError` when `options.start` is not a valid anchor. */
  constructor(options: VerifyOptions = {}) {
    if (options.start !== undefined) validateStart(options.start);
    this.key = options.key;
    this.maxIssues = options.maxIssues ?? 100;
    this.firstSeq = options.start?.seq ?? 0;
    this.expectedSeq = this.firstSeq;
    this.expectedPrev = options.start ? options.start.prev : null;
    this.lastSeq = this.firstSeq - 1;
    this.highestSeq = this.firstSeq - 1;
    // Sorted so `open` in the result comes out in seq order (Map keeps insertion order).
    for (const s of [...(options.start?.open ?? [])].sort((a, b) => a - b)) this.pending.set(s, false);
    this.checkpoint = this.acceptCheckpoint(options);
  }

  /** Validate the checkpoint option once, up front; the per-record check then trusts its shape. */
  private acceptCheckpoint(options: VerifyOptions): Checkpoint | undefined {
    const cp: unknown = options.checkpoint;
    if (cp === undefined) return undefined;
    const problem = checkpointProblem(cp);
    if (problem !== null) {
      this.report({ kind: 'checkpoint-mismatch', message: problem });
      return undefined;
    }
    const valid = cp as Checkpoint;
    if (valid.mac !== undefined) {
      if (options.key === undefined) {
        const message = 'checkpoint carries a MAC but no key was supplied to check it';
        this.report({ kind: 'checkpoint-forged', message });
      } else if (!digestEquals(valid.mac, checkpointMac(valid, options.key))) {
        this.report({ kind: 'checkpoint-forged', message: 'checkpoint MAC does not verify' });
      }
    } else if (options.requireSignedCheckpoint === true) {
      this.report({ kind: 'checkpoint-forged', message: 'checkpoint is unsigned but a signed one is required' });
    }
    return valid;
  }

  /** Record an issue found outside the verifier (e.g. an unparseable log line). */
  report(issue: Issue): void {
    this.issueCount++;
    if (this.issues.length >= this.maxIssues) return;
    // Drop absent locators so `--json` output and deep-equality tests see no `undefined` keys.
    this.issues.push(Object.fromEntries(Object.entries(issue).filter(([, v]) => v !== undefined)) as unknown as Issue);
  }

  push(raw: unknown): void {
    if (this.finished) throw new Error('ChainVerifier.push called after finish');
    const index = this.index++;
    const problem = raw instanceof UnreadableRecord ? raw.reason : shapeProblem(raw);
    if (problem !== null) {
      this.reportMalformed(raw, index, problem);
      return;
    }
    const r = raw as AuditRecord;
    const t = Date.parse(r.ts);
    this.checkPosition(r, index);
    this.checkLink(r, index);
    this.checkContent(r, index);
    // 4. Time order.
    if (t < this.lastTime) {
      const message = `ts ${r.ts} is earlier than the preceding record`;
      this.report({ kind: 'time-regression', seq: r.seq, index, message });
    }
    this.checkDecision(r, index);
    this.checkCheckpoint(r, index);
    this.advance(r, t);
  }

  private reportMalformed(raw: unknown, index: number, problem: string): void {
    const seq = isObject(raw) && Number.isSafeInteger(raw.seq) ? (raw.seq as number) : undefined;
    const line = raw instanceof UnreadableRecord ? raw.line : undefined;
    this.report({
      kind: 'malformed',
      index,
      message: problem,
      ...(seq === undefined ? {} : { seq }),
      ...(line === undefined ? {} : { line }),
    });
    // The next link can no longer be predicted; assume one record was consumed.
    this.expectedSeq++;
    this.expectedPrev = undefined;
  }

  /**
   * 1. Position. Contiguous seq numbers catch deletion, insertion, duplication and
   *    reordering even when every record is internally consistent.
   */
  private checkPosition(r: AuditRecord, index: number): void {
    const seq = r.seq;
    if (index === 0 && seq !== this.expectedSeq) {
      const message = `chain starts at seq ${seq}, expected ${this.expectedSeq} (records removed from the front?)`;
      this.report({ kind: 'bad-start', seq, index, message });
    } else if (seq > this.expectedSeq) {
      const missing = seq - this.expectedSeq;
      const message = `seq jumps from ${this.expectedSeq - 1} to ${seq}: ${missing} record(s) missing`;
      this.report({ kind: 'seq-gap', seq, index, message });
    } else if (seq < this.expectedSeq) {
      const message = `seq ${seq} after ${this.expectedSeq - 1}: records reordered or duplicated`;
      this.report({ kind: 'seq-regression', seq, index, message });
    }
  }

  /**
   * 2. Link. `prev` must be the hash of the record actually stored before this one.
   *    Checking only that each record hashes correctly against its OWN `prev` field
   *    (the original bug) accepts any subset of records in any order.
   */
  private checkLink(r: AuditRecord, index: number): void {
    if (this.expectedPrev === undefined || r.prev === this.expectedPrev) return;
    if (index === 0) {
      const message = 'first record does not link to genesis / the start anchor';
      this.report({ kind: 'bad-start', seq: r.seq, index, message });
    } else {
      const message = 'prev does not match the hash of the preceding record';
      this.report({ kind: 'prev-mismatch', seq: r.seq, index, message });
    }
  }

  /** 3. Content. The hash covers every field, so an edit anywhere shows up here. */
  private checkContent(r: AuditRecord, index: number): void {
    let expected: string;
    try {
      expected = recordHash(r as unknown as Record<string, unknown>, this.key);
    } catch (err) {
      const why = err instanceof CanonicalizationError ? err.message : String(err);
      this.report({ kind: 'malformed', seq: r.seq, index, message: `cannot hash record: ${why}` });
      return;
    }
    if (!digestEquals(expected, r.hash)) {
      const message = 'stored hash does not match the record (edited, or wrong key)';
      this.report({ kind: 'hash-mismatch', seq: r.seq, index, message });
    }
  }

  /** 5. Two-phase bookkeeping. No outcome value switches these checks off. */
  private checkDecision(r: AuditRecord, index: number): void {
    if (r.type === 'entry') {
      if (r.pending === true) this.pending.set(r.seq, false);
      return;
    }
    const state = this.pending.get(r.decides);
    if (state === false) {
      this.pending.set(r.decides, true);
    } else if (state === true) {
      this.report({ kind: 'duplicate-decision', seq: r.seq, index, message: `entry ${r.decides} was already decided` });
    } else if (r.decides >= this.firstSeq && r.decides < r.seq) {
      const message = `seq ${r.decides} is not a pending entry`;
      this.report({ kind: 'decision-without-pending', seq: r.seq, index, message });
    } else {
      const message = `decides seq ${r.decides}, which is not an earlier entry in this chain`;
      this.report({ kind: 'orphan-decision', seq: r.seq, index, message });
    }
  }

  /** 6. Checkpoint. */
  private checkCheckpoint(r: AuditRecord, index: number): void {
    if (this.checkpoint?.seq !== r.seq) return;
    this.checkpointSeen = true;
    if (!digestEquals(r.hash, this.checkpoint.hash)) {
      const message = 'record at the checkpoint seq has a different hash: the chain was rewritten';
      this.report({ kind: 'checkpoint-mismatch', seq: r.seq, index, message });
    }
  }

  /** Advance from the STORED values so one bad record yields a localized report, not a cascade. */
  private advance(r: AuditRecord, t: number): void {
    this.expectedSeq = Math.max(this.expectedSeq, r.seq + 1);
    this.expectedPrev = r.hash;
    if (t >= this.lastTime) {
      this.lastTime = t;
      this.latestTs = r.ts;
    }
    this.lastSeq = r.seq;
    this.lastHash = r.hash;
    this.highestSeq = Math.max(this.highestSeq, r.seq);
  }

  finish(): VerifyResult {
    if (!this.finished) {
      this.finished = true;
      const cp = this.checkpoint;
      if (cp !== undefined && cp.seq >= 0 && !this.checkpointSeen) {
        if (this.highestSeq < cp.seq) {
          const [ends, cut] = [this.highestSeq, cp.seq - this.highestSeq];
          const message = `checkpoint covers seq ${cp.seq} but the chain ends at ${ends}: ${cut} record(s) cut off`;
          this.report({ kind: 'truncated', seq: cp.seq, message });
        } else {
          const message = `no valid record with seq ${cp.seq} was found`;
          this.report({ kind: 'checkpoint-mismatch', seq: cp.seq, message });
        }
      }
    }
    const open: number[] = [];
    for (const [seq, decided] of this.pending) if (!decided) open.push(seq);
    return {
      ok: this.issueCount === 0,
      checked: this.index,
      head: { seq: this.lastSeq, hash: this.lastHash, count: this.lastSeq + 1 },
      open,
      latestTs: this.latestTs,
      issues: [...this.issues],
      issuesTruncated: this.issueCount > this.issues.length,
    };
  }
}

/** Verify records held in memory, in stored order. */
export function verifyRecords(records: Iterable<unknown>, options: VerifyOptions = {}): VerifyResult {
  const v = new ChainVerifier(options);
  for (const r of records) v.push(r);
  return v.finish();
}

/** Verify records from an async source (a database cursor, a file stream), in stored order. */
export async function verifyRecordsAsync(
  records: AsyncIterable<unknown> | Iterable<unknown>,
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  const v = new ChainVerifier(options);
  try {
    for await (const r of records) v.push(r);
  } catch (err) {
    // Fail closed: a read error is never a clean bill of health.
    const why = err instanceof Error ? err.message : String(err);
    v.report({ kind: 'malformed', message: `could not read records: ${why}` });
  }
  return v.finish();
}
