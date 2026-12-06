// Append a few tool calls to an in-memory chain and verify it.
import assert from 'node:assert/strict';
import { AuditChain, MemoryStore, verifyRecords } from '../dist/index.js';

// A fixed clock makes the printed hashes reproducible (they match the README).
let t = Date.parse('2026-01-01T00:00:00.000Z');
const now = () => new Date((t += 1000));

const store = new MemoryStore();
const audit = await AuditChain.open(store, { now });

await audit.append({ tool: 'read_file', args: { path: 'README.md' } });
await audit.append({ tool: 'search', args: { q: 'hash chain' } });
await audit.append({ tool: 'write_file', args: { path: 'notes.txt', bytes: 42 } });

// The same three lines are shown at the top of the README.
for (const r of store.records) {
  const prev = String(r.prev).slice(0, 8).padEnd(8);
  console.log(`#${r.seq} prev=${prev}  hash=${r.hash.slice(0, 8)}  ${JSON.stringify(r.data)}`);
}
const result = verifyRecords(store.records);
console.log(`ok=${result.ok} checked=${result.checked}`);
assert.equal(result.ok, true);
assert.equal(result.head.hash, '5395137a557c4c581d33be66decb15a378c13f1848583d5976184cf92d25f054');
