import type { JsonValue } from './canonical.js';

/** Record format version. Bumped if the hashed layout ever changes. */
export const FORMAT_VERSION = 1 as const;

interface RecordBase {
  v: typeof FORMAT_VERSION;
  /** 0-based position in the chain. Contiguous: no gaps, no repeats. */
  seq: number;
  /** ISO-8601 append time. Non-decreasing along the chain. */
  ts: string;
  /** `hash` of the record at `seq - 1`, or `null` for the genesis record. */
  prev: string | null;
  /** Hex digest over every other field of this record (see `recordHash`). */
  hash: string;
}

/** An audited event, e.g. one tool call. */
export interface EntryRecord<T extends JsonValue = JsonValue> extends RecordBase {
  type: 'entry';
  /** True when the entry awaits a decision (approval gate). */
  pending?: true;
  /** The immutable payload. */
  data: T;
}

/**
 * The second phase of a pending entry: approved, denied, timed out... It is its
 * own link in the chain, not an in-place edit of the entry, so the log stays
 * strictly append-only and deleting a decision leaves a seq gap that verify
 * reports (an in-place "decision" column can simply be reset to pending).
 */
export interface DecisionRecord extends RecordBase {
  type: 'decision';
  /** Seq of the pending entry this decides. Must be earlier in the chain. */
  decides: number;
  /** e.g. "approved", "denied", "timed_out". Non-empty. */
  outcome: string;
  /** Who or what decided; `null` when not attributable (e.g. a timeout). */
  by: string | null;
}

export type AuditRecord<T extends JsonValue = JsonValue> = EntryRecord<T> | DecisionRecord;

/**
 * A point-in-time commitment to the chain: "the record at `seq` had `hash`,
 * and the chain held `count` records". Publish it somewhere the log's writer
 * cannot rewrite (another system, a ticket, a signed message, a git commit) and
 * a later verify proves nothing was cut off the end or rewritten wholesale.
 */
export interface Checkpoint {
  v: typeof FORMAT_VERSION;
  /** Seq of the last record, or -1 for an empty chain. */
  seq: number;
  /** Hash of the last record, or null for an empty chain. */
  hash: string | null;
  /** Number of records (always `seq + 1`). */
  count: number;
  /** When the checkpoint was taken. */
  ts: string;
  /** HMAC over the checkpoint when it was taken with a key. */
  mac?: string;
}

/** A conventional tool-call payload. Any JSON payload works; this shape is a convenience. */
export interface ToolCallData {
  [key: string]: JsonValue | undefined;
  tool: string;
  args: JsonValue;
  server?: string;
  classification?: string;
  actor?: string;
  session?: string;
}

export type IssueKind =
  /** Not shaped like an AuditRecord, or a log line is not valid JSON. */
  | 'malformed'
  /** The first record does not start the chain (or the supplied start anchor). */
  | 'bad-start'
  /** A seq number was skipped: one or more records were deleted. */
  | 'seq-gap'
  /** A seq number went backwards or repeated: records were reordered or duplicated. */
  | 'seq-regression'
  /** `prev` does not equal the previous record's `hash`: the link is broken. */
  | 'prev-mismatch'
  /** Recomputed hash differs from the stored one: the record was edited (or the key is wrong). */
  | 'hash-mismatch'
  /** A decision targets an entry that exists but was not pending. */
  | 'decision-without-pending'
  /** A second decision for an entry that was already decided. */
  | 'duplicate-decision'
  /** A decision targets a seq that is not an earlier entry in this chain. */
  | 'orphan-decision'
  /** A timestamp goes backwards. */
  | 'time-regression'
  /** The chain is shorter than the checkpoint says: records were cut off the end. */
  | 'truncated'
  /** The record at the checkpoint's seq has a different hash: the chain was rewritten. */
  | 'checkpoint-mismatch'
  /** The checkpoint's MAC does not verify with the supplied key. */
  | 'checkpoint-forged';

export interface Issue {
  kind: IssueKind;
  /** Seq the issue concerns, when known. */
  seq?: number;
  /** 0-based position in the input sequence of records. */
  index?: number;
  /** 1-based line number, for issues found while reading a file. */
  line?: number;
  message: string;
}
