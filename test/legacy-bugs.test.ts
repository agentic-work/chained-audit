/**
 * Regression tests for the integrity bugs found in the verifier this library
 * replaces. `legacyVerify` is a minimal model of that verifier's logic, kept
 * here only to prove each attack really did pass it. Every attack must pass
 * the legacy model and fail `verifyRecords`.
 *
 * The legacy design, in short:
 *   hash = SHA256(prev ?? "GENESIS" | field1 | field2 | ...)
 *   verify(): read the first `limit` rows ordered by timestamp; for each row,
 *   skip it if it has no hash ("legacy, un-chained"); otherwise recompute the
 *   hash from the row's OWN stored prev and compare. Decisions were an in-place
 *   column checked only when decision was not "pending"/"auto" and a decided_at
 *   was present.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AuditChain,
  ChainWriteError,
  MemoryStore,
  canonicalJson,
  recordHash,
  verifyRecords,
  type DecisionRecord,
  type EntryRecord,
} from '../src/index.js';
import { buildChain, kinds, rehash } from './helpers.js';

interface LegacyRow {
  id: string;
  prev: string | null;
  hash: string | null;
  tool: string;
  args: string;
  createdAt: string;
  decision: string;
  decidedAt: string | null;
  decisionHash: string | null;
}

const pipe = (prev: string | null, fields: string[]): string =>
  createHash('sha256').update([prev ?? 'GENESIS', ...fields].join('|')).digest('hex');

const contentHash = (r: LegacyRow): string => pipe(r.prev, ['tool_call', r.tool, r.args, r.createdAt]);
const decisionHash = (r: LegacyRow): string => pipe(r.hash, ['tool_call_decision', r.decision, r.decidedAt ?? '']);

function legacyBuild(n: number): LegacyRow[] {
  const rows: LegacyRow[] = [];
  let prev: string | null = null;
  for (let i = 0; i < n; i++) {
    const r: LegacyRow = {
      id: `row${i}`,
      prev,
      hash: null,
      tool: `tool_${i}`,
      args: JSON.stringify({ i }),
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      decision: i % 2 ? 'denied' : 'auto',
      decidedAt: i % 2 ? new Date(Date.UTC(2026, 0, 1, 0, 1, i)).toISOString() : null,
      decisionHash: null,
    };
    r.hash = contentHash(r);
    if (r.decision === 'denied') r.decisionHash = decisionHash(r);
    rows.push(r);
    prev = r.hash;
  }
  return rows;
}

function legacyVerify(rows: LegacyRow[], limit = 100): boolean {
  for (const r of rows.slice(0, limit)) {
    if (!r.hash) continue; // "legacy un-chained row"
    if (contentHash(r) !== r.hash) return false; // checks against the row's OWN prev only
    const decided = r.decision !== 'pending' && r.decision !== 'auto';
    if (decided && r.decidedAt) {
      if (!r.decisionHash || decisionHash(r) !== r.decisionHash) return false;
    }
  }
  return true;
}

describe('legacy bug 1: links were never checked against the preceding row', () => {
  it('deleting a row passed the legacy verifier', () => {
    const rows = legacyBuild(6);
    rows.splice(2, 1);
    expect(legacyVerify(rows)).toBe(true);
  });
  it('reordering rows passed the legacy verifier', () => {
    expect(legacyVerify(legacyBuild(6).reverse())).toBe(true);
  });
  it('both are caught now', async () => {
    const { store } = await buildChain(6);
    const deleted = structuredClone(store.records);
    deleted.splice(2, 1);
    expect(verifyRecords(deleted).ok).toBe(false);
    expect(verifyRecords(structuredClone(store.records).reverse()).ok).toBe(false);
  });
});

describe('legacy bug 2: a row with no hash was skipped as "legacy"', () => {
  it('blanking the hash and editing the row passed the legacy verifier', () => {
    const rows = legacyBuild(4);
    rows[1]!.hash = null;
    rows[1]!.tool = 'something_else';
    // row 2 still points at the old hash via its own prev, and is only checked against that
    expect(legacyVerify(rows)).toBe(true);
  });
  it('is reported as malformed now', async () => {
    const { store } = await buildChain(4);
    const recs = structuredClone(store.records) as unknown as Record<string, unknown>[];
    recs[1]!.hash = null;
    expect(kinds(verifyRecords(recs))).toContain('malformed');
  });
});

describe('legacy bug 3: only the first `limit` rows were ever verified', () => {
  it('tampering after row 100 passed the legacy verifier', () => {
    const rows = legacyBuild(150);
    rows[140]!.tool = 'rm -rf';
    expect(legacyVerify(rows)).toBe(true);
  });
  it('every record is verified now', async () => {
    const { store } = await buildChain(150);
    const recs = structuredClone(store.records);
    const last = recs[recs.length - 2]!;
    if (last.type === 'entry') last.data = 'rm -rf';
    else last.outcome = 'approved';
    expect(kinds(verifyRecords(recs))).toContain('hash-mismatch');
  });
});

describe('legacy bug 4: the decision check could be switched off from the row', () => {
  it('resetting a denial to "auto" (or nulling decided_at) passed the legacy verifier', () => {
    const a = legacyBuild(4);
    a[1]!.decision = 'auto';
    expect(legacyVerify(a)).toBe(true);
    const b = legacyBuild(4);
    b[1]!.decision = 'approved';
    b[1]!.decidedAt = null;
    expect(legacyVerify(b)).toBe(true);
  });
  it('decisions are their own hashed, seq-numbered records now', async () => {
    const { store } = await buildChain(4); // the decision is not the last record
    const recs = structuredClone(store.records);
    const i = recs.findIndex((r) => r.type === 'decision');
    const removed = [...recs.slice(0, i), ...recs.slice(i + 1)];
    expect(kinds(verifyRecords(removed))).toContain('seq-gap');
    (recs[i] as DecisionRecord).outcome = 'approved';
    expect(kinds(verifyRecords(recs))).toContain('hash-mismatch');
  });
});

describe('legacy bug 5: "|"-joined fields are ambiguous', () => {
  it('two different rows shared a legacy hash', () => {
    const a = pipe(null, ['tool_call', 'read', 'x|y']);
    const b = pipe(null, ['tool_call', 'read|x', 'y']);
    expect(a).toBe(b);
  });
  it('structured canonical JSON keeps fields apart now', () => {
    const base = { v: 1, seq: 0, ts: '2026-01-01T00:00:00.000Z', prev: null, type: 'entry' };
    const a = recordHash({ ...base, data: { tool: 'read', args: 'x|y' } });
    const b = recordHash({ ...base, data: { tool: 'read|x', args: 'y' } });
    expect(a).not.toBe(b);
  });
});

describe('legacy bug 6: keys sorted with localeCompare depend on the host locale', () => {
  it('two locales order the same keys differently', () => {
    const keys = ['z', 'ä'];
    expect([...keys].sort(new Intl.Collator('de').compare)).toEqual(['ä', 'z']);
    expect([...keys].sort(new Intl.Collator('sv').compare)).toEqual(['z', 'ä']);
  });
  it('code-unit order is the same everywhere now', () => {
    expect(canonicalJson({ z: 1, ä: 2 })).toBe('{"z":1,"ä":2}');
  });
});

describe('legacy bug 7: the tip moved before the write was confirmed', () => {
  it('a failed write leaves the tip where it was and stops the writer', async () => {
    const inner = new MemoryStore();
    let fail = false;
    const chain = await AuditChain.open({
      read: () => inner.read(),
      append: async (r) => {
        if (fail) throw new Error('insert failed');
        await inner.append(r);
      },
    });
    const first = await chain.append({ tool: 'a', args: {} });
    fail = true;
    await expect(chain.append({ tool: 'b', args: {} })).rejects.toBeInstanceOf(ChainWriteError);
    expect(chain.head).toEqual({ seq: first.seq, hash: first.hash });
    fail = false;
    await expect(chain.append({ tool: 'c', args: {} })).rejects.toBeInstanceOf(ChainWriteError);
    expect(verifyRecords(inner.records).ok).toBe(true);
  });
});

describe('legacy bug 8, no checkpoint: truncation was invisible', () => {
  it('cutting the newest rows passed the legacy verifier', () => {
    expect(legacyVerify(legacyBuild(10).slice(0, 4))).toBe(true);
  });
  it('a checkpoint catches it now', async () => {
    const { store, chain } = await buildChain(10);
    const cp = await chain.checkpoint();
    expect(kinds(verifyRecords(store.records.slice(0, 4), { checkpoint: cp }))).toEqual(['truncated']);
  });
});

describe('legacy bug 8, no key: a stripped, re-linked forgery passes any unkeyed chain', () => {
  it('a keyed chain rejects a re-hash made without the key', async () => {
    const key = 'demo-key-not-secret';
    const { store } = await buildChain(4, key);
    const recs = structuredClone(store.records);
    recs[0] = rehash({ ...(recs[0] as EntryRecord), data: 'forged' });
    expect(kinds(verifyRecords(recs, { key }))).toContain('hash-mismatch');
  });
});
