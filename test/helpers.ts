import {
  AuditChain,
  MemoryStore,
  recordHash,
  type AuditRecord,
  type HashKey,
  type IssueKind,
  type VerifyResult,
} from '../src/index.js';

/** Deterministic clock: each call is one second after the previous. */
export function fakeClock(startIso = '2026-01-01T00:00:00.000Z'): () => Date {
  let t = Date.parse(startIso);
  return () => {
    const d = new Date(t);
    t += 1000;
    return d;
  };
}

/** A chain of `n` tool-call entries, every third one pending and decided. */
export async function buildChain(n: number, key?: HashKey): Promise<{ store: MemoryStore; chain: AuditChain }> {
  const store = new MemoryStore();
  const chain = await AuditChain.open(store, { key, now: fakeClock() });
  for (let i = 0; i < n; i++) {
    const pending = i % 3 === 2;
    const call = { tool: `tool_${i}`, args: { i, path: `/tmp/f${i}` }, classification: pending ? 'MUTATING' : 'READ' };
    const e = await chain.append(call, { pending });
    if (pending) await chain.decide(e.seq, i % 2 ? 'approved' : 'denied', 'reviewer');
  }
  return { store, chain };
}

export function kinds(result: VerifyResult): IssueKind[] {
  return result.issues.map((i) => i.kind);
}

/** Recompute a record's hash after an edit, as an attacker who knows the format (but not the key) would. */
export function rehash(r: AuditRecord, key?: HashKey): AuditRecord {
  return { ...r, hash: recordHash(r as unknown as Record<string, unknown>, key) };
}

/** Re-link and re-hash a whole sequence: the strongest unkeyed forgery. */
export function forgeChain(records: AuditRecord[], key?: HashKey): AuditRecord[] {
  let prev: string | null = null;
  return records.map((r, seq) => {
    const fixed = rehash({ ...r, seq, prev }, key);
    prev = fixed.hash;
    return fixed;
  });
}
