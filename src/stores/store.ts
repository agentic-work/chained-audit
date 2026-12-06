import type { AuditRecord } from '../types.js';

/**
 * Where records live. A store only needs to append and to replay in the order
 * it appended; all integrity logic lives in the chain and the verifier, so a
 * store can be a file, a database table, an object-store prefix, or a queue.
 *
 * The store MUST return records in append order. For SQL, order by the `seq`
 * column (unique, not null), never by a timestamp: timestamps can tie, and a
 * tie-broken order is not the order that was hashed.
 */
export interface AuditStore {
  /** Replay every stored record, oldest first. Unreadable items may be yielded as `UnreadableRecord`. */
  read(): AsyncIterable<unknown>;
  /** Durably append one record. Must reject if the record was not stored. */
  append(record: AuditRecord): Promise<void>;
}

/** Placeholder a store yields for an item it could not decode, so the verifier reports it in place. */
export class UnreadableRecord {
  constructor(
    readonly reason: string,
    readonly line?: number,
  ) {}
}
