import type { AuditRecord } from '../types.js';
import type { AuditStore } from './store.js';

/** In-process store. `records` is exposed on purpose: tests and demos tamper with it. */
export class MemoryStore implements AuditStore {
  readonly records: AuditRecord[];

  constructor(records: AuditRecord[] = []) {
    this.records = records;
  }

  async *read(): AsyncIterable<unknown> {
    // Hand out copies so a caller holding a record cannot mutate the store by accident.
    for (const r of this.records) yield structuredClone(r);
  }

  async append(record: AuditRecord): Promise<void> {
    this.records.push(structuredClone(record));
  }
}
