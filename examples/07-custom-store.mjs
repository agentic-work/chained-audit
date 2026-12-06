// Any backend works: implement read() (in append order) and append().
// This one mimics a SQL table with a UNIQUE seq column, the property that
// stops two writers from forking the chain.
import assert from 'node:assert/strict';
import { AuditChain, verifyRecordsAsync } from '../dist/index.js';

class TableStore {
  rows = new Map(); // seq -> serialized row, as a database would hold it

  async *read() {
    const seqs = [...this.rows.keys()].sort((a, b) => a - b); // ORDER BY seq, never by timestamp
    for (const s of seqs) yield JSON.parse(this.rows.get(s));
  }

  async append(record) {
    if (this.rows.has(record.seq)) throw new Error(`unique violation on seq ${record.seq}`);
    this.rows.set(record.seq, JSON.stringify(record));
  }
}

const table = new TableStore();
const writerA = await AuditChain.open(table);
const writerB = await AuditChain.open(table); // a second process that opened at the same tip
await writerA.append({ tool: 'a', args: {} });
await assert.rejects(writerB.append({ tool: 'b', args: {} }), /unique violation/);
console.log('second writer was stopped by the unique seq constraint; it must reopen');

const reopened = await AuditChain.open(table);
await reopened.append({ tool: 'b', args: {} });
const result = await verifyRecordsAsync(table.read());
console.log(`ok=${result.ok} records=${result.checked}`);
assert.equal(result.ok, true);
