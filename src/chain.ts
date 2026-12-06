import { toJsonValue, type JsonValue } from './canonical.js';
import { checkpointMac, digestEquals, recordHash, type HashKey } from './hash.js';
import type { AuditStore } from './stores/store.js';
import { FORMAT_VERSION, type Checkpoint, type DecisionRecord, type EntryRecord } from './types.js';
import {
  checkpointProblem,
  verifyRecordsAsync,
  type SegmentStart,
  type VerifyOptions,
  type VerifyResult,
} from './verify.js';

export interface AuditChainOptions {
  /** HMAC key. Use the same key to verify. Omit for plain SHA-256. */
  key?: HashKey;
  /** Clock, for tests. Default `() => new Date()`. */
  now?: (() => Date) | undefined;
  /**
   * Verify the whole stored chain before accepting new writes (default true).
   * Extending a chain that is already broken would bury the damage under fresh,
   * valid-looking links, so by default `open` refuses with `ChainIntegrityError`.
   */
  verifyOnOpen?: boolean | undefined;
  /** Segment anchor when the store does not begin at genesis (see `VerifyOptions.start`). */
  start?: SegmentStart | undefined;
}

export class ChainIntegrityError extends Error {
  override name = 'ChainIntegrityError';
  constructor(readonly result: VerifyResult) {
    const first = result.issues[0];
    const what = first === undefined ? 'unknown issue' : `${first.kind}: ${first.message}`;
    super(`audit chain failed verification: ${what}`);
  }
}

/** Raised after a store write failed. The chain stops accepting writes until reopened. */
export class ChainWriteError extends Error {
  override name = 'ChainWriteError';
}

/**
 * The writer. One instance per store; all writes go through a single queue so
 * two concurrent appends can never link to the same predecessor and fork the
 * chain. The in-memory tip only advances after the store confirms the write:
 * advancing first would leave the next record pointing at a hash that was
 * never stored.
 */
export class AuditChain<T extends JsonValue = JsonValue> {
  private readonly store: AuditStore;
  private readonly key: HashKey;
  private readonly now: () => Date;
  private readonly start: AuditChainOptions['start'];
  private nextSeq: number;
  private tip: string | null;
  private lastTs: number;
  private readonly openPending: Set<number>;
  private queue: Promise<unknown> = Promise.resolve();
  private failure: Error | null = null;

  private constructor(store: AuditStore, options: AuditChainOptions, state: VerifyResult) {
    this.store = store;
    this.key = options.key;
    this.now = options.now ?? (() => new Date());
    this.start = options.start;
    this.nextSeq = state.head.seq + 1;
    this.tip = state.head.seq >= (options.start?.seq ?? 0) ? state.head.hash : (options.start?.prev ?? null);
    this.lastTs = state.latestTs === null ? Number.NEGATIVE_INFINITY : Date.parse(state.latestTs);
    this.openPending = new Set(state.open);
  }

  /** Load (and by default verify) the store, then return a writer positioned at its tip. */
  static async open<T extends JsonValue = JsonValue>(
    store: AuditStore,
    options: AuditChainOptions = {},
  ): Promise<AuditChain<T>> {
    const result = await verifyRecordsAsync(store.read(), { key: options.key, start: options.start });
    if (!result.ok && options.verifyOnOpen !== false) throw new ChainIntegrityError(result);
    return new AuditChain<T>(store, options, result);
  }

  /** Seq and hash of the newest record (seq -1 / hash null when empty). */
  get head(): { seq: number; hash: string | null } {
    return { seq: this.nextSeq - 1, hash: this.tip };
  }

  /** Seqs of pending entries still waiting for a decision. */
  pending(): number[] {
    return [...this.openPending].sort((a, b) => a - b);
  }

  /**
   * Append an entry. `data` is normalised to plain JSON first, and that exact
   * value is what is stored and hashed. Pass `{ pending: true }` for an action
   * that must be decided later with `decide`.
   */
  async append(data: T, options: { pending?: boolean } = {}): Promise<EntryRecord<T>> {
    // Normalised before queueing so bad input is rejected without touching the chain.
    const normalized = toJsonValue(data) as T;
    return this.enqueue(async () => {
      const base = this.nextBase();
      const body: Omit<EntryRecord<T>, 'hash'> = options.pending === true
        ? { ...base, type: 'entry', pending: true, data: normalized }
        : { ...base, type: 'entry', data: normalized };
      const record = { ...body, hash: recordHash(body, this.key) } as EntryRecord<T>;
      await this.write(record);
      if (options.pending === true) this.openPending.add(record.seq);
      return record;
    });
  }

  /** Record the decision for a pending entry. Each pending entry can be decided exactly once. */
  async decide(seq: number, outcome: string, by: string | null = null): Promise<DecisionRecord> {
    // Runtime checks for untyped callers, made before queueing as in `append`:
    // the writer must never emit a record its own verifier rejects.
    if (typeof outcome !== 'string' || outcome.length === 0) throw new TypeError('outcome must be a non-empty string');
    if (by !== null && typeof by !== 'string') throw new TypeError('by must be a string or null');
    return this.enqueue(async () => {
      if (!this.openPending.has(seq)) throw new Error(`seq ${seq} is not a pending entry awaiting a decision`);
      const body: Omit<DecisionRecord, 'hash'> = { ...this.nextBase(), type: 'decision', decides: seq, outcome, by };
      const record: DecisionRecord = { ...body, hash: recordHash(body, this.key) };
      await this.write(record);
      this.openPending.delete(seq);
      return record;
    });
  }

  /**
   * Commit to the current head. Store the result OUTSIDE the log (another
   * system, a ticket, a git commit) and pass it to verify later to detect
   * truncation and wholesale rewrites. Signed with the chain's key, if any.
   */
  checkpoint(): Promise<Checkpoint> {
    return this.enqueue(() => {
      const { seq, hash } = this.head;
      const cp: Checkpoint = { v: FORMAT_VERSION, seq, hash, count: seq + 1, ts: this.now().toISOString() };
      if (this.key !== undefined) cp.mac = checkpointMac(cp, this.key);
      return cp;
    });
  }

  /** Re-read and verify the store with this chain's key. */
  verify(options: Omit<VerifyOptions, 'key'> = {}): Promise<VerifyResult> {
    return verifyRecordsAsync(this.store.read(), { start: this.start, ...options, key: this.key });
  }

  private nextBase(): { v: typeof FORMAT_VERSION; seq: number; ts: string; prev: string | null } {
    // Timestamps never go backwards along the chain, even if the wall clock does.
    const t = Math.max(this.now().getTime(), this.lastTs);
    return { v: FORMAT_VERSION, seq: this.nextSeq, ts: new Date(t).toISOString(), prev: this.tip };
  }

  private async write(record: EntryRecord<T> | DecisionRecord): Promise<void> {
    try {
      await this.store.append(record);
    } catch (err) {
      // We do not know whether the record landed. Stop writing rather than guess.
      const why = err instanceof Error ? err.message : String(err);
      this.failure = new ChainWriteError(`store append failed at seq ${record.seq}: ${why}`, { cause: err });
      throw this.failure;
    }
    this.nextSeq = record.seq + 1;
    this.tip = record.hash;
    this.lastTs = Date.parse(record.ts);
  }

  private enqueue<R>(task: () => R | Promise<R>): Promise<R> {
    const run = async (): Promise<R> => {
      if (this.failure !== null) throw this.failure;
      return task();
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
}

/** Check a checkpoint's MAC. Unsigned or malformed checkpoints return false. */
export function verifyCheckpoint(cp: Checkpoint, key: Exclude<HashKey, undefined>): boolean {
  if (checkpointProblem(cp) !== null || cp.mac === undefined) return false;
  return digestEquals(cp.mac, checkpointMac(cp, key));
}
