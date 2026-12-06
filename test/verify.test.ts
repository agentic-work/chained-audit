import { describe, expect, it } from 'vitest';
import {
  ChainVerifier,
  checkpointMac,
  digestEquals,
  parseCheckpoint,
  verifyRecords,
  verifyRecordsAsync,
  type AuditRecord,
  type Checkpoint,
  type DecisionRecord,
  type EntryRecord,
  type Issue,
} from '../src/index.js';
import { buildChain, forgeChain, kinds, rehash } from './helpers.js';

const KEY = 'test-only-key-not-a-secret';

async function records(n = 9, key?: string): Promise<{ recs: AuditRecord[]; cp: Checkpoint }> {
  const { store, chain } = await buildChain(n, key);
  return { recs: structuredClone(store.records), cp: await chain.checkpoint() };
}

describe('a well-formed chain', () => {
  it('verifies intact', async () => {
    const { recs, cp } = await records();
    expect(recs).toHaveLength(12);
    const r = verifyRecords(recs, { checkpoint: cp });
    expect(r).toMatchObject({ ok: true, checked: 12, issues: [], open: [], issuesTruncated: false });
    expect(r.head).toEqual({ seq: 11, hash: recs[11]!.hash, count: 12 });
  });

  it('verifies an empty chain', () => {
    expect(verifyRecords([]))
      .toMatchObject({ ok: true, checked: 0, head: { seq: -1, hash: null, count: 0 }, latestTs: null });
  });

  it('reports the latest timestamp, for the writer to resume from', async () => {
    const { recs } = await records();
    expect(verifyRecords(recs).latestTs).toBe(recs[recs.length - 1]!.ts);
  });

  it('verifies with a key, and fails with the wrong key or none', async () => {
    const { recs } = await records(6, KEY);
    expect(verifyRecords(recs, { key: KEY }).ok).toBe(true);
    expect(kinds(verifyRecords(recs, { key: 'other' }))).toContain('hash-mismatch');
    expect(kinds(verifyRecords(recs))).toContain('hash-mismatch');
  });

  it('survives a JSON round-trip with scrambled key order (jsonb-style churn)', async () => {
    const { recs } = await records();
    const scramble = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(scramble);
      if (v && typeof v === 'object') {
        return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, scramble(x)]));
      }
      return v;
    };
    const churned = JSON.parse(JSON.stringify(scramble(recs))) as unknown[];
    expect(verifyRecords(churned).ok).toBe(true);
  });

  it('works from an async source', async () => {
    const { recs } = await records();
    async function* gen() {
      for (const r of recs) yield r;
    }
    expect((await verifyRecordsAsync(gen())).ok).toBe(true);
  });

  it('fails closed when the source throws mid-read', async () => {
    const { recs } = await records();
    async function* gen() {
      yield recs[0];
      throw new Error('connection reset');
    }
    const r = await verifyRecordsAsync(gen());
    expect(r.ok).toBe(false);
    expect(r.issues).toEqual([{ kind: 'malformed', message: 'could not read records: connection reset' }]);
  });

  it('fails closed when the source throws something that is not an Error', async () => {
    // Typed unknown, as a value thrown by third-party code is: a database driver can throw a bare string.
    const reason: unknown = 'socket closed';
    async function* gen(): AsyncGenerator {
      yield* [];
      throw reason;
    }
    const r = await verifyRecordsAsync(gen());
    expect(r.issues).toEqual([{ kind: 'malformed', message: 'could not read records: socket closed' }]);
  });

  it('keeps the latest timestamp when a later record is back-dated', async () => {
    const { recs } = await records();
    recs[11] = rehash({ ...recs[11]!, ts: '2025-01-01T00:00:00.000Z' });
    const r = verifyRecords(recs);
    expect(kinds(r)).toEqual(['time-regression']);
    expect(r.latestTs).toBe(recs[10]!.ts);
  });
});

describe('tampering is detected', () => {
  it('editing an entry payload', async () => {
    const { recs } = await records();
    const e = recs.find((x): x is EntryRecord => x.type === 'entry' && x.seq > 3)!;
    e.data = { tool: 'tool_3', args: { i: 3, path: '/etc/shadow' }, classification: 'READ' };
    const r = verifyRecords(recs);
    expect(r.ok).toBe(false);
    expect(r.issues).toEqual([expect.objectContaining({ kind: 'hash-mismatch', seq: e.seq })]);
  });

  it('editing a decision outcome (denied -> approved)', async () => {
    const { recs } = await records();
    const d = recs.find((x): x is DecisionRecord => x.type === 'decision' && x.outcome === 'denied')!;
    d.outcome = 'approved';
    expect(verifyRecords(recs).issues).toEqual([expect.objectContaining({ kind: 'hash-mismatch', seq: d.seq })]);
  });

  it('editing a record and re-hashing it (unkeyed) breaks the next link', async () => {
    const { recs } = await records();
    (recs[2] as EntryRecord).data = { tool: 'innocent', args: {} };
    recs[2] = rehash(recs[2]!);
    expect(verifyRecords(recs).issues).toEqual([expect.objectContaining({ kind: 'prev-mismatch', seq: 3 })]);
  });

  it('editing and re-hashing the LAST record is caught by a checkpoint', async () => {
    const { recs, cp } = await records();
    const last = recs.length - 1;
    const edit = recs[last]!.type === 'entry' ? { data: 'x' } : { outcome: 'approved' };
    recs[last] = rehash({ ...recs[last]!, ...edit });
    expect(verifyRecords(recs).ok).toBe(true); // a bare hash chain cannot see this...
    expect(kinds(verifyRecords(recs, { checkpoint: cp }))).toEqual(['checkpoint-mismatch']); // ...a checkpoint can
  });

  it('editing and re-hashing a keyed chain without the key', async () => {
    const { recs } = await records(6, KEY);
    (recs[1] as EntryRecord).data = 'forged';
    recs[1] = rehash(recs[1]!); // attacker has no key: plain SHA-256
    expect(kinds(verifyRecords(recs, { key: KEY }))).toContain('hash-mismatch');
  });

  it('a wholesale re-forged unkeyed chain is caught by a checkpoint', async () => {
    const { recs, cp } = await records();
    const entries = recs.filter((x) => x.type === 'entry'); // drop every decision record, then re-link
    const forged = forgeChain(entries);
    expect(verifyRecords(forged).ok).toBe(true);
    expect(verifyRecords(forged, { checkpoint: cp }).ok).toBe(false);
  });

  it('a wholesale re-forged chain cannot pass with the key', async () => {
    const { recs } = await records(6, KEY);
    const forged = forgeChain(recs.slice(1));
    expect(verifyRecords(forged, { key: KEY }).ok).toBe(false);
  });

  it('blanking a hash is not an "un-chained legacy row" skip', async () => {
    const { recs } = await records();
    (recs[4] as unknown as Record<string, unknown>).hash = null;
    (recs[4] as EntryRecord).data = 'anything';
    expect(verifyRecords(recs).issues[0]).toMatchObject({ kind: 'malformed', seq: 4 });
  });

  it('adding a field the format does not define', async () => {
    const { recs } = await records();
    (recs[0] as unknown as Record<string, unknown>).note = 'hidden';
    expect(kinds(verifyRecords(recs))).toContain('malformed');
  });

  it('changing seq or prev on a record', async () => {
    const { recs } = await records();
    recs[5] = { ...recs[5]!, prev: recs[3]!.hash };
    expect(kinds(verifyRecords(recs))).toEqual(expect.arrayContaining(['prev-mismatch', 'hash-mismatch']));
  });

  it('flipping an entry from pending to not-pending (hiding that it needed approval)', async () => {
    const { recs } = await records();
    const p = recs.find((x): x is EntryRecord => x.type === 'entry' && x.pending === true)!;
    delete (p as { pending?: true }).pending;
    expect(kinds(verifyRecords(recs))).toContain('hash-mismatch');
  });

  it.each(['2026-01-01', '2026-01-01T00:00:06Z', '2026-01-01T01:00:06.000+01:00', 'Thu, 01 Jan 2026 00:00:06 GMT'])(
    'a timestamp re-spelt as %s, even when re-hashed',
    async (ts) => {
      const { recs } = await records();
      recs[6] = rehash({ ...recs[6]!, ts });
      const first = verifyRecords(recs).issues[0];
      expect(first).toMatchObject({ kind: 'malformed', seq: 6 });
      expect(first?.message).toMatch(/ISO-8601/);
    },
  );

  it('back-dating a record', async () => {
    const { recs } = await records();
    recs[6] = rehash({ ...recs[6]!, ts: '2025-01-01T00:00:00.000Z' });
    const r = verifyRecords(recs);
    expect(kinds(r)).toContain('time-regression');
  });
});

describe('deletion is detected', () => {
  it('deleting a record from the middle', async () => {
    const { recs } = await records();
    recs.splice(4, 1);
    const r = verifyRecords(recs);
    expect(r.ok).toBe(false);
    expect(kinds(r)).toEqual(expect.arrayContaining(['seq-gap', 'prev-mismatch']));
    expect(r.issues[0]).toMatchObject({ seq: 5, index: 4 });
  });

  it('deleting a decision record (making a denial look undecided)', async () => {
    const { recs } = await records();
    const i = recs.findIndex((x) => x.type === 'decision' && x.outcome === 'denied');
    recs.splice(i, 1);
    expect(kinds(verifyRecords(recs))).toContain('seq-gap');
  });

  it('deleting a run of records', async () => {
    const { recs } = await records();
    recs.splice(2, 5);
    const r = verifyRecords(recs);
    expect(r.issues[0]?.message).toMatch(/5 record\(s\) missing/);
  });

  it('deleting records from the front', async () => {
    const { recs } = await records();
    const r = verifyRecords(recs.slice(3));
    expect(kinds(r)).toContain('bad-start');
  });

  it('deleting from the front and re-labelling the new first record as genesis', async () => {
    const { recs } = await records();
    const rest = recs.slice(3);
    rest[0] = rehash({ ...rest[0]!, seq: 0, prev: null });
    expect(verifyRecords(rest).ok).toBe(false);
  });
});

describe('reordering is detected', () => {
  it('swapping two adjacent records', async () => {
    const { recs } = await records();
    [recs[3], recs[4]] = [recs[4]!, recs[3]!];
    const r = verifyRecords(recs);
    expect(kinds(r)).toEqual(expect.arrayContaining(['seq-gap', 'seq-regression', 'prev-mismatch']));
  });

  it('moving a record to the end', async () => {
    const { recs } = await records();
    recs.push(recs.splice(1, 1)[0]!);
    expect(verifyRecords(recs).ok).toBe(false);
  });

  it('duplicating (replaying) a record', async () => {
    const { recs } = await records();
    recs.splice(5, 0, structuredClone(recs[4]!));
    expect(kinds(verifyRecords(recs))).toEqual(expect.arrayContaining(['seq-regression', 'prev-mismatch']));
  });

  it('reversing the whole log', async () => {
    const { recs } = await records();
    expect(verifyRecords([...recs].reverse()).ok).toBe(false);
  });
});

describe('truncation is detected (with a checkpoint)', () => {
  it('cutting records off the end', async () => {
    const { recs, cp } = await records();
    const short = recs.slice(0, 8);
    expect(verifyRecords(short).ok).toBe(true); // undetectable without an outside reference
    const r = verifyRecords(short, { checkpoint: cp });
    expect(r.issues).toEqual([expect.objectContaining({ kind: 'truncated', seq: 11 })]);
    expect(r.issues[0]?.message).toMatch(/4 record\(s\) cut off/);
  });

  it('emptying the log entirely', async () => {
    const { cp } = await records();
    expect(kinds(verifyRecords([], { checkpoint: cp }))).toEqual(['truncated']);
  });

  it('records appended after the checkpoint are fine', async () => {
    const { store, chain } = await buildChain(5);
    const cp = await chain.checkpoint();
    await chain.append({ tool: 'later', args: {} });
    expect(verifyRecords(store.records, { checkpoint: cp }).ok).toBe(true);
  });

  it('a forged checkpoint is caught by its MAC', async () => {
    const { recs, cp } = await records(6, KEY);
    const short = recs.slice(0, 4);
    const fake: Checkpoint = { ...cp, seq: 3, count: 4, hash: short[3]!.hash };
    expect(kinds(verifyRecords(short, { key: KEY, checkpoint: fake }))).toEqual(['checkpoint-forged']);
    expect(verifyRecords(recs, { key: KEY, checkpoint: cp }).ok).toBe(true);
  });

  it('requireSignedCheckpoint rejects an unsigned checkpoint', async () => {
    const { recs } = await records(6, KEY);
    const last = recs[recs.length - 1]!;
    const unsigned: Checkpoint = { v: 1, seq: last.seq, hash: last.hash, count: last.seq + 1, ts: last.ts };
    expect(verifyRecords(recs, { key: KEY, checkpoint: unsigned }).ok).toBe(true);
    const result = verifyRecords(recs, { key: KEY, checkpoint: unsigned, requireSignedCheckpoint: true });
    expect(kinds(result)).toEqual(['checkpoint-forged']);
  });

  it('an internally inconsistent checkpoint', async () => {
    const { recs, cp } = await records();
    expect(kinds(verifyRecords(recs, { checkpoint: { ...cp, count: 3 } }))).toContain('checkpoint-mismatch');
  });

  const TS = '2026-01-01T00:00:00.000Z';
  const H = 'a'.repeat(64);
  it.each([
    ['null', null, 'checkpoint is not an object'],
    ['an array', [], 'checkpoint is not an object'],
    ['a missing ts on a signed checkpoint', { v: 1, seq: 0, hash: H, count: 1, mac: 'b'.repeat(64) },
      'checkpoint ts is not an ISO-8601 UTC timestamp'],
    ['a non-hex mac', { v: 1, seq: -1, hash: null, count: 0, ts: TS, mac: 'zz' }, 'checkpoint mac is not a hex digest'],
    ['a hash on an empty checkpoint', { v: 1, seq: -1, hash: H, count: 0, ts: TS },
      'checkpoint hash does not match its seq'],
    ['no hash on a non-empty checkpoint', { v: 1, seq: 0, hash: null, count: 1, ts: TS },
      'checkpoint hash does not match its seq'],
    ['a future format version', { v: 2, seq: -1, hash: null, count: 0, ts: TS }, 'unsupported checkpoint version'],
    ['a seq below -1', { v: 1, seq: -2, hash: H, count: -1, ts: TS }, 'checkpoint seq is not an integer >= -1'],
    ['a fractional seq', { v: 1, seq: 1.5, hash: H, count: 2.5, ts: TS }, 'checkpoint seq is not an integer >= -1'],
    ['a count that is not seq + 1', { v: 1, seq: 2, hash: H, count: 2, ts: TS }, 'checkpoint count is not seq + 1'],
  ])('a malformed checkpoint (%s) fails closed instead of being ignored or throwing', async (_name, bad, message) => {
    const { recs } = await records(3, KEY);
    const r = verifyRecords(recs, { key: KEY, checkpoint: bad as unknown as Checkpoint });
    expect(r.ok).toBe(false);
    expect(r.issues).toEqual([{ kind: 'checkpoint-mismatch', message }]);
    expect(() => parseCheckpoint(bad)).toThrow(new TypeError(message));
  });

  it('parseCheckpoint accepts what checkpoint() produces', async () => {
    const { cp } = await records(3, KEY);
    expect(parseCheckpoint(JSON.parse(JSON.stringify(cp)))).toEqual(cp);
  });

  it('accepts the checkpoint of an empty chain, and records appended after it', async () => {
    const empty = { v: 1, seq: -1, hash: null, count: 0, ts: TS };
    expect(parseCheckpoint(empty)).toEqual(empty);
    const { recs } = await records(3);
    expect(verifyRecords(recs, { checkpoint: empty as Checkpoint })).toMatchObject({ ok: true, issues: [] });
  });

  it('detects truncation to nothing against the checkpoint of a one-record chain', async () => {
    const { store, chain } = await buildChain(1);
    const cp = await chain.checkpoint();
    expect(verifyRecords(store.records, { checkpoint: cp }).ok).toBe(true);
    expect(verifyRecords([], { checkpoint: cp }).issues).toEqual([
      { kind: 'truncated', seq: 0, message: 'checkpoint covers seq 0 but the chain ends at -1: 1 record(s) cut off' },
    ]);
  });

  it('reports a checkpoint whose record is malformed, not a truncation', async () => {
    const { recs } = await records();
    const at = recs[4]!;
    const cp: Checkpoint = { v: 1, seq: 4, hash: at.hash, count: 5, ts: at.ts };
    (recs[4] as unknown as Record<string, unknown>).hash = '';
    expect(verifyRecords(recs, { checkpoint: cp }).issues).toEqual([
      { kind: 'malformed', seq: 4, index: 4, message: 'hash is missing or not a hex digest' },
      { kind: 'checkpoint-mismatch', seq: 4, message: 'no valid record with seq 4 was found' },
    ]);
  });

  it('reports a rewritten record at the checkpoint seq', async () => {
    const { recs, cp } = await records();
    recs[11] = rehash({ ...recs[11]!, ts: recs[11]!.ts.replace('.000Z', '.001Z') });
    expect(verifyRecords(recs, { checkpoint: cp }).issues).toEqual([{
      kind: 'checkpoint-mismatch', seq: 11, index: 11,
      message: 'record at the checkpoint seq has a different hash: the chain was rewritten',
    }]);
  });

  it('reports a signed checkpoint checked without a key', async () => {
    const { recs, cp } = await records(3);
    const signed: Checkpoint = { ...cp, mac: checkpointMac(cp, KEY) };
    expect(verifyRecords(recs, { checkpoint: signed }).issues).toEqual([
      { kind: 'checkpoint-forged', message: 'checkpoint carries a MAC but no key was supplied to check it' },
    ]);
    expect(verifyRecords(recs, { checkpoint: signed, key: KEY }).ok).toBe(false);
  });

  it('names the reason a checkpoint is forged or unsigned', async () => {
    const { recs, cp } = await records(3, KEY);
    expect(verifyRecords(recs, { key: KEY, checkpoint: { ...cp, mac: 'c'.repeat(64) } }).issues)
      .toEqual([{ kind: 'checkpoint-forged', message: 'checkpoint MAC does not verify' }]);
    const { mac: _mac, ...unsigned } = cp;
    expect(verifyRecords(recs, { key: KEY, checkpoint: unsigned, requireSignedCheckpoint: true }).issues)
      .toEqual([{ kind: 'checkpoint-forged', message: 'checkpoint is unsigned but a signed one is required' }]);
  });
});

describe('decision rules', () => {
  it('a decision on a non-pending entry', async () => {
    const { recs } = await records(2);
    const decision = {
      v: 1, type: 'decision', seq: 0, ts: recs[1]!.ts, prev: null, decides: 0, outcome: 'approved',
    } as const;
    const forged = forgeChain([...recs, { ...decision, by: 'x', hash: '' }]);
    expect(verifyRecords(forged).issues).toEqual([
      { kind: 'decision-without-pending', seq: 2, index: 2, message: 'seq 0 is not a pending entry' },
    ]);
  });

  it('a second decision for the same entry', async () => {
    const { recs } = await records(3);
    const first = recs.find((x): x is DecisionRecord => x.type === 'decision')!;
    const forged = forgeChain([...recs, { ...first, outcome: 'approved' }]);
    expect(verifyRecords(forged).issues).toEqual([
      { kind: 'duplicate-decision', seq: 4, index: 4, message: 'entry 2 was already decided' },
    ]);
  });

  it('a decision for a seq that does not exist', async () => {
    const { recs } = await records(2);
    const orphan = {
      v: 1, type: 'decision', seq: 0, ts: recs[1]!.ts, prev: null, decides: 99, outcome: 'approved',
    } as const;
    const forged = forgeChain([...recs, { ...orphan, by: null, hash: '' }]);
    expect(verifyRecords(forged).issues).toEqual([{
      kind: 'orphan-decision', seq: 2, index: 2, message: 'decides seq 99, which is not an earlier entry in this chain',
    }]);
  });

  it('a decision that decides itself', async () => {
    const { recs } = await records(2);
    const self = {
      v: 1, type: 'decision', seq: 0, ts: recs[1]!.ts, prev: null, decides: 2, outcome: 'approved', by: null,
    } as const;
    const forged = forgeChain([...recs, { ...self, hash: '' }]);
    expect(kinds(verifyRecords(forged))).toEqual(['orphan-decision']);
  });

  it('reports undecided pending entries as open', async () => {
    const { store, chain } = await buildChain(3);
    const e = await chain.append({ tool: 'rm', args: { path: '/' } }, { pending: true });
    expect(verifyRecords(store.records).open).toEqual([e.seq]);
  });
});

describe('segments (archived prefix)', () => {
  it('lists carried-over open entries in seq order', async () => {
    const { recs } = await records();
    const r = verifyRecords(recs.slice(5), { start: { seq: 5, prev: recs[4]!.hash, open: [3, 1, 2] } });
    expect(r.open).toEqual([1, 2, 3]);
  });

  it.each([
    ['a negative seq', { seq: -1, prev: null }, /start\.seq/],
    ['a fractional seq', { seq: 1.5, prev: 'a'.repeat(64) }, /start\.seq/],
    ['a prev on seq 0', { seq: 0, prev: 'a'.repeat(64) }, /start\.prev/],
    ['a null prev after seq 0', { seq: 3, prev: null }, /start\.prev/],
    ['a non-digest prev', { seq: 3, prev: 'abc' }, /start\.prev/],
    ['an open seq at or after the anchor', { seq: 3, prev: 'a'.repeat(64), open: [3] }, /start\.open/],
    ['a negative open seq', { seq: 3, prev: 'a'.repeat(64), open: [-1] }, /start\.open/],
  ])('rejects an anchor with %s instead of narrowing it silently', (_name, start, message) => {
    expect(() => verifyRecords([], { start })).toThrow(TypeError);
    expect(() => verifyRecords([], { start })).toThrow(message);
  });

  it('verifies a suffix against a start anchor', async () => {
    const { recs } = await records();
    const tail = recs.slice(5);
    expect(verifyRecords(tail).ok).toBe(false);
    expect(verifyRecords(tail, { start: { seq: 5, prev: recs[4]!.hash } }).ok).toBe(true);
    expect(kinds(verifyRecords(tail.slice(1), { start: { seq: 5, prev: recs[4]!.hash } }))).toContain('bad-start');
  });

  it('accepts the genesis anchor, which is what verifying from the start means', async () => {
    const { recs } = await records();
    expect(verifyRecords(recs, { start: { seq: 0, prev: null } })).toEqual(verifyRecords(recs));
  });

  it('accepts seq 0 as an entry that was open at the anchor', async () => {
    const { recs } = await records();
    expect(verifyRecords(recs.slice(5), { start: { seq: 5, prev: recs[4]!.hash, open: [0] } }).open).toEqual([0]);
  });

  it('measures a truncated segment from its anchor', async () => {
    const { recs } = await records();
    const cp: Checkpoint = { v: 1, seq: 6, hash: recs[6]!.hash, count: 7, ts: recs[6]!.ts };
    expect(verifyRecords([], { start: { seq: 5, prev: recs[4]!.hash }, checkpoint: cp }).issues).toEqual([
      { kind: 'truncated', seq: 6, message: 'checkpoint covers seq 6 but the chain ends at 4: 2 record(s) cut off' },
    ]);
  });
});

describe('record shape', () => {
  // buildChain(3) stores entries 0 and 1, pending entry 2 and decision 3 (deciding 2). Each row breaks one field of
  // one record; the verifier must name that field and nothing else, because the records around it are intact.
  const DIGEST = 'a'.repeat(64);
  const SEQ = 'seq is not a non-negative integer';
  const PREV = 'prev is not a hex digest or null';
  const DECIDES = 'decides is not a non-negative integer';
  const shapeCases: [string, number, (r: Record<string, unknown>) => void, Omit<Issue, 'kind' | 'index'>][] = [
    ['a negative seq', 1, (r) => { r.seq = -1; }, { seq: -1, message: SEQ }],
    ['a fractional seq', 1, (r) => { r.seq = 1.5; }, { message: SEQ }],
    ['a string seq', 1, (r) => { r.seq = '1'; }, { message: SEQ }],
    ['a future version', 1, (r) => { r.v = 2; }, { seq: 1, message: 'unsupported format version 2' }],
    ['a missing ts', 1, (r) => { delete r.ts; }, { seq: 1, message: 'ts is not an ISO-8601 UTC timestamp' }],
    ['a short prev', 1, (r) => { r.prev = 'abc'; }, { seq: 1, message: PREV }],
    ['a prev with a prefix', 1, (r) => { r.prev = `x${DIGEST}`; }, { seq: 1, message: PREV }],
    ['a prev with a suffix', 1, (r) => { r.prev = `${DIGEST}x`; }, { seq: 1, message: PREV }],
    ['a prev in an array', 1, (r) => { r.prev = [DIGEST]; }, { seq: 1, message: PREV }],
    ['a missing hash', 1, (r) => { delete r.hash; }, { seq: 1, message: 'hash is missing or not a hex digest' }],
    ['an unknown type', 1, (r) => { r.type = 'note'; }, { seq: 1, message: 'unknown record type "note"' }],
    ['pending: false', 1, (r) => { r.pending = false; }, { seq: 1, message: 'pending must be true or absent' }],
    ['no data', 1, (r) => { delete r.data; }, { seq: 1, message: 'data is missing' }],
    ['data: undefined', 1, (r) => { r.data = undefined; }, { seq: 1, message: 'data is missing' }],
    ['an extra entry field', 1, (r) => { r.note = 'x'; }, { seq: 1, message: 'unexpected field "note"' }],
    ['a negative decides', 3, (r) => { r.decides = -1; }, { seq: 3, message: DECIDES }],
    ['a fractional decides', 3, (r) => { r.decides = 1.5; }, { seq: 3, message: DECIDES }],
    ['an empty outcome', 3, (r) => { r.outcome = ''; }, { seq: 3, message: 'outcome is empty' }],
    ['a numeric outcome', 3, (r) => { r.outcome = 42; }, { seq: 3, message: 'outcome is empty' }],
    ['a numeric by', 3, (r) => { r.by = 42; }, { seq: 3, message: 'by is not a string or null' }],
    ['data on a decision', 3, (r) => { r.data = 'x'; }, { seq: 3, message: 'unexpected field "data"' }],
  ];

  it.each(shapeCases)('reports %s as malformed, and only that', async (_name, index, breakIt, issue) => {
    const { recs } = await records(3);
    breakIt(recs[index] as unknown as Record<string, unknown>);
    expect(verifyRecords(recs).issues).toEqual([{ kind: 'malformed', index, ...issue }]);
  });

  it.each([
    ['an array', []],
    ['a string', 'x'],
    ['a number', 42],
    ['null', null],
  ])('reports a record that is %s as not an object', async (_name, value) => {
    const { recs } = await records(3);
    recs.splice(1, 1, value as unknown as AuditRecord);
    expect(verifyRecords(recs).issues).toEqual([{ kind: 'malformed', index: 1, message: 'record is not an object' }]);
  });

  it('reports a string a store cannot keep (a lone surrogate) as unhashable', async () => {
    const { recs } = await records(3);
    // A hand-edited log line holding "\ud800" parses to exactly this string.
    (recs[1] as EntryRecord).data = '\ud800';
    expect(verifyRecords(recs).issues).toEqual([{
      kind: 'malformed', seq: 1, index: 1, message: 'cannot hash record: lone surrogate in string at $[2].data',
    }]);
  });

  it('reports a record whose data throws while being serialised', async () => {
    const { recs } = await records(3);
    (recs[1] as unknown as Record<string, unknown>).data = {
      toJSON: () => {
        throw new Error('getter failed');
      },
    };
    expect(verifyRecords(recs).issues).toEqual([
      { kind: 'malformed', seq: 1, index: 1, message: 'cannot hash record: Error: getter failed' },
    ]);
  });
});

describe('issue reports', () => {
  // buildChain(9) stores 12 records: entries 0, 1, 4, 5, 8, 9; pending entries 2, 6, 10, each decided by the next seq.
  it('a deleted record: the gap and the broken link, with their seqs and positions', async () => {
    const { recs } = await records();
    recs.splice(4, 1);
    expect(verifyRecords(recs).issues).toEqual([
      { kind: 'seq-gap', seq: 5, index: 4, message: 'seq jumps from 3 to 5: 1 record(s) missing' },
      { kind: 'prev-mismatch', seq: 5, index: 4, message: 'prev does not match the hash of the preceding record' },
    ]);
  });

  it('two swapped records: every misplaced seq, link and timestamp', async () => {
    const { recs } = await records();
    [recs[3], recs[4]] = [recs[4]!, recs[3]!];
    const prevMismatch = 'prev does not match the hash of the preceding record';
    const backwards = `ts ${recs[4].ts} is earlier than the preceding record`;
    expect(verifyRecords(recs).issues).toEqual([
      { kind: 'seq-gap', seq: 4, index: 3, message: 'seq jumps from 2 to 4: 1 record(s) missing' },
      { kind: 'prev-mismatch', seq: 4, index: 3, message: prevMismatch },
      { kind: 'seq-regression', seq: 3, index: 4, message: 'seq 3 after 4: records reordered or duplicated' },
      { kind: 'prev-mismatch', seq: 3, index: 4, message: prevMismatch },
      { kind: 'time-regression', seq: 3, index: 4, message: backwards },
      { kind: 'prev-mismatch', seq: 5, index: 5, message: prevMismatch },
    ]);
  });

  it('records removed from the front: the start, the link to genesis and the stranded decision', async () => {
    const { recs } = await records();
    const removed = 'chain starts at seq 3, expected 0 (records removed from the front?)';
    expect(verifyRecords(recs.slice(3)).issues).toEqual([
      { kind: 'bad-start', seq: 3, index: 0, message: removed },
      { kind: 'bad-start', seq: 3, index: 0, message: 'first record does not link to genesis / the start anchor' },
      { kind: 'decision-without-pending', seq: 3, index: 0, message: 'seq 2 is not a pending entry' },
    ]);
  });

  it('an edited record: the hash mismatch', async () => {
    const { recs } = await records();
    (recs[1] as EntryRecord).data = 'edited';
    expect(verifyRecords(recs).issues).toEqual([{
      kind: 'hash-mismatch', seq: 1, index: 1, message: 'stored hash does not match the record (edited, or wrong key)',
    }]);
  });
});

describe('ChainVerifier lifecycle', () => {
  it('reports at finish once, however often finish is called', async () => {
    const { recs, cp } = await records();
    const v = new ChainVerifier({ checkpoint: cp });
    for (const r of recs.slice(0, 8)) v.push(r);
    const first = v.finish();
    expect(kinds(first)).toEqual(['truncated']);
    expect(v.finish()).toEqual(first);
  });

  it('refuses a record pushed after finish', () => {
    const v = new ChainVerifier();
    v.finish();
    expect(() => {
      v.push({});
    }).toThrow(new Error('ChainVerifier.push called after finish'));
  });
});

describe('reporting', () => {
  it('caps the issue list but still fails', async () => {
    const { recs } = await records();
    const r = verifyRecords([...recs].reverse(), { maxIssues: 2 });
    expect(r.ok).toBe(false);
    expect(r.issues).toHaveLength(2);
    expect(r.issuesTruncated).toBe(true);
  });

  it('rejects garbage input without throwing', () => {
    const r = verifyRecords([null, 42, 'x', [], { v: 2 }]);
    expect(r.ok).toBe(false);
    expect(new Set(kinds(r))).toEqual(new Set(['malformed']));
  });
});

describe('digestEquals', () => {
  it('compares digests by value', () => {
    expect(digestEquals('a'.repeat(64), 'a'.repeat(64))).toBe(true);
    expect(digestEquals('a'.repeat(64), 'b'.repeat(64))).toBe(false);
    expect(digestEquals('a'.repeat(64), 'a'.repeat(63))).toBe(false);
  });

  it('returns false, not throws, for equal-length strings of different byte length', () => {
    expect(digestEquals('é'.repeat(64), 'a'.repeat(64))).toBe(false);
  });

  it('returns false for non-strings', () => {
    expect(digestEquals(null, 'a')).toBe(false);
    expect(digestEquals('a', null)).toBe(false);
    expect(digestEquals(1, 1)).toBe(false);
  });
});
