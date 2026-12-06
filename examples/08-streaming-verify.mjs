// ChainVerifier checks a stream one record at a time, so a log far larger
// than memory can be verified straight from a database cursor or file stream.
import assert from 'node:assert/strict';
import { AuditChain, ChainVerifier, MemoryStore } from '../dist/index.js';

const store = new MemoryStore();
const audit = await AuditChain.open(store);
const N = 20000;
for (let i = 0; i < N; i++) await audit.append({ tool: 'tick', args: { i } });

const t0 = performance.now();
const v = new ChainVerifier({ maxIssues: 10 });
for await (const r of store.read()) v.push(r);
const result = v.finish();
console.log(`verified ${result.checked} records in ${Math.round(performance.now() - t0)} ms: ok=${result.ok}`);
assert.equal(result.ok, true);
assert.equal(result.checked, N);
