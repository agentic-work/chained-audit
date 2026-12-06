// After archiving old records, verify only the live tail against an anchor:
// the seq after the last archived record, that record's hash, and any
// approvals that were still open at the boundary.
import assert from 'node:assert/strict';
import { AuditChain, MemoryStore, verifyRecords } from '../dist/index.js';

const store = new MemoryStore();
const audit = await AuditChain.open(store);
await audit.append({ tool: 'old', args: {} });
const p = await audit.append({ tool: 'deploy', args: {} }, { pending: true });
await audit.append({ tool: 'old', args: {} });
// ---- archive boundary: records 0..2 move to cold storage ----
const anchor = { seq: 3, prev: store.records[2].hash, open: [p.seq] };
await audit.decide(p.seq, 'approved', 'alice');
await audit.append({ tool: 'new', args: {} });

const tail = store.records.slice(3);
const r = verifyRecords(tail, { start: anchor });
console.log(`tail of ${r.checked} records verified against the anchor: ok=${r.ok}`);
assert.equal(r.ok, true);
assert.equal(verifyRecords(tail.slice(1), { start: anchor }).ok, false);
console.log('dropping the first tail record is still caught');
