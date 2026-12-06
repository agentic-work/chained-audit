// Two-phase records: a risky call is logged as pending, then decided.
// The decision is its own link in the chain, never an in-place edit.
import assert from 'node:assert/strict';
import { AuditChain, MemoryStore, foldDecisions, verifyRecords } from '../dist/index.js';

const store = new MemoryStore();
const audit = await AuditChain.open(store);

await audit.append({ tool: 'list_pods', args: { ns: 'default' }, classification: 'READ' });
const del = await audit.append(
  { tool: 'delete_pod', args: { name: 'web-1' }, classification: 'MUTATING' },
  { pending: true },
);
const scale = await audit.append(
  { tool: 'scale', args: { replicas: 0 }, classification: 'MUTATING' },
  { pending: true },
);

console.log('awaiting decision:', audit.pending());
await audit.decide(del.seq, 'approved', 'alice');
await audit.decide(scale.seq, 'denied', 'bob');

for (const e of foldDecisions(store.records)) {
  console.log(`  #${e.seq} ${e.status.padEnd(8)} ${e.decidedBy ?? ''}\t${e.data.tool}`);
}
const result = verifyRecords(store.records);
assert.equal(result.ok, true);
assert.deepEqual(result.open, []);
console.log('chain intact, no open approvals');
