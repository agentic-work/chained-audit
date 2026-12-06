// Wrap an agent's tools so every call is audited before it runs, and calls
// classified as mutating wait for an approval decision first.
import assert from 'node:assert/strict';
import { AuditChain, MemoryStore, foldDecisions, verifyRecords } from '../dist/index.js';

const tools = {
  get_weather: { mutating: false, run: async ({ city }) => `sunny in ${city}` },
  send_email: { mutating: true, run: async ({ to }) => `sent to ${to}` },
};

// Stand-in for a human reviewer or a policy engine.
const approve = async (call) => (call.args.to?.endsWith('@example.com') ? 'approved' : 'denied');

function audited(audit, approver) {
  return async function call(tool, args, actor) {
    const spec = tools[tool];
    if (!spec) throw new Error(`unknown tool ${tool}`);
    const data = { tool, args, actor, classification: spec.mutating ? 'MUTATING' : 'READ' };
    const entry = await audit.append(data, { pending: spec.mutating });
    if (spec.mutating) {
      const outcome = await approver(data);
      await audit.decide(entry.seq, outcome, 'policy');
      if (outcome !== 'approved') return { denied: true };
    }
    return { result: await spec.run(args) };
  };
}

const store = new MemoryStore();
const call = audited(await AuditChain.open(store), approve);
const results = [
  await call('get_weather', { city: 'Lisbon' }, 'agent-1'),
  await call('send_email', { to: 'ops@example.com' }, 'agent-1'),
  await call('send_email', { to: 'someone@elsewhere.test' }, 'agent-1'),
];
for (const r of results) console.log(r);
assert.deepEqual(results, [{ result: 'sunny in Lisbon' }, { result: 'sent to ops@example.com' }, { denied: true }]);

const lines = foldDecisions(store.records).map(
  (e) => `  #${e.seq} ${e.status.padEnd(8)} ${e.data.tool} ${JSON.stringify(e.data.args)}`,
);
for (const line of lines) console.log(line);
assert.deepEqual(lines, [
  '  #0 auto     get_weather {"city":"Lisbon"}',
  '  #1 approved send_email {"to":"ops@example.com"}',
  '  #3 denied   send_email {"to":"someone@elsewhere.test"}',
]);
assert.equal(verifyRecords(store.records).ok, true);
