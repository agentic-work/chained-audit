// Every attack the verifier is built to catch, one at a time.
import assert from 'node:assert/strict';
import { AuditChain, MemoryStore, verifyRecords } from '../dist/index.js';

// A fixed clock, one second per record, makes the reported kinds reproducible: on the wall clock two appends
// sometimes share a millisecond, and then a swap would only sometimes be a time-regression too.
let t = Date.parse('2026-01-01T00:00:00.000Z');
const now = () => new Date((t += 1000));

const store = new MemoryStore();
const audit = await AuditChain.open(store, { now });
for (let i = 0; i < 6; i++) {
  const e = await audit.append({ tool: `tool_${i}`, args: { i } }, { pending: i === 2 });
  if (i === 2) await audit.decide(e.seq, 'denied', 'reviewer');
}
// Keep the checkpoint somewhere the log's writer cannot touch.
const checkpoint = await audit.checkpoint();
const clean = () => structuredClone(store.records);

// Each attack, and the issue kinds the verifier reports for it (as listed in the README).
const attacks = {
  'edit a payload': (r) => {
    r[1].data.args.i = 999;
    return r;
  },
  'flip a denial to approved': (r) => {
    r.find((x) => x.type === 'decision').outcome = 'approved';
    return r;
  },
  'delete a record': (r) => {
    r.splice(2, 1);
    return r;
  },
  'delete the decision record': (r) => r.filter((x) => x.type !== 'decision'),
  'swap two records': (r) => {
    [r[1], r[2]] = [r[2], r[1]];
    return r;
  },
  'replay a record': (r) => {
    r.splice(3, 0, structuredClone(r[2]));
    return r;
  },
  'cut records off the end': (r) => r.slice(0, 4),
  'drop records from the front': (r) => r.slice(2),
};

const expected = {
  'edit a payload': 'hash-mismatch',
  'flip a denial to approved': 'hash-mismatch',
  'delete a record': 'seq-gap, prev-mismatch, decision-without-pending',
  'delete the decision record': 'seq-gap, prev-mismatch',
  'swap two records': 'seq-gap, prev-mismatch, seq-regression, time-regression',
  'replay a record': 'seq-regression, prev-mismatch',
  'cut records off the end': 'truncated',
  'drop records from the front': 'bad-start',
};

for (const [name, attack] of Object.entries(attacks)) {
  const result = verifyRecords(attack(clean()), { checkpoint });
  const reported = [...new Set(result.issues.map((i) => i.kind))].join(', ');
  console.log(`${name.padEnd(28)} -> ${reported}`);
  assert.equal(result.ok, false, name);
  assert.equal(reported, expected[name], name);
}
assert.equal(verifyRecords(clean(), { checkpoint }).ok, true);
console.log(`${'untouched'.padEnd(28)} -> intact`);
