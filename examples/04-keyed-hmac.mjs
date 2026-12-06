// With a key, links are HMAC-SHA256: someone who can write the log but cannot
// read the key cannot re-forge it. Supply the key from your secret store.
import assert from 'node:assert/strict';
import { AuditChain, MemoryStore, recordHash, verifyRecords } from '../dist/index.js';

const key = process.env.AUDIT_HMAC_KEY ?? 'example-only-key-do-not-use';
const store = new MemoryStore();
const audit = await AuditChain.open(store, { key });
await audit.append({ tool: 'transfer', args: { amount: 10 } });
await audit.append({ tool: 'transfer', args: { amount: 20 } });

// The attacker edits the first record and recomputes every link, but has no key.
const forged = structuredClone(store.records);
forged[0].data.args.amount = 10000;
let prev = null;
for (const r of forged) {
  r.prev = prev;
  r.hash = recordHash(r); // plain SHA-256: the best they can do
  prev = r.hash;
}
const withKey = verifyRecords(forged, { key });
console.log('forgery, checked with the key:', withKey.ok ? 'ACCEPTED' : `rejected (${withKey.issues[0].kind})`);
assert.equal(withKey.ok, false);
assert.equal(verifyRecords(store.records, { key }).ok, true);
console.log('genuine chain, checked with the key: intact');
