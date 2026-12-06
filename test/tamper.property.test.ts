/**
 * Property tests: for any chain shape and any single tampering operation, the
 * verifier must report the damage. Example-based tests in verify.test.ts pin
 * the exact issue kinds; these check that no position or chain length slips
 * through.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { verifyRecords, type AuditRecord, type Checkpoint } from '../src/index.js';
import { buildChain, forgeChain, rehash } from './helpers.js';

const PROPS = { seed: 0xa0d17, numRuns: 150 } as const;

/** n entries (every third pending + decided) give between n and ~4n/3 records. */
const chainLength = fc.integer({ min: 2, max: 24 });

async function fixture(n: number, key?: string): Promise<{ recs: AuditRecord[]; cp: Checkpoint }> {
  const { store, chain } = await buildChain(n, key);
  return { recs: structuredClone(store.records), cp: await chain.checkpoint() };
}

/** Pick an index in [0, len) from a fraction, so fast-check can shrink positions independently of length. */
const at = (fraction: number, len: number): number => Math.min(len - 1, Math.floor(fraction * len));
const fraction = fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true });

function edit(r: AuditRecord): AuditRecord {
  return r.type === 'entry' ? { ...r, data: { tampered: true } } : { ...r, outcome: `${r.outcome}-tampered` };
}

describe('any single tampering operation is detected', () => {
  it('an untouched chain of any length verifies, with and without its checkpoint', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, async (n) => {
        const { recs, cp } = await fixture(n);
        expect(verifyRecords(recs).ok).toBe(true);
        expect(verifyRecords(recs, { checkpoint: cp }).ok).toBe(true);
      }),
      PROPS,
    );
  });

  it('editing any field of any record, without re-hashing', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, fraction, async (n, f) => {
        const { recs } = await fixture(n);
        const i = at(f, recs.length);
        recs[i] = edit(recs[i]!);
        expect(verifyRecords(recs).ok).toBe(false);
      }),
      PROPS,
    );
  });

  it('deleting any record (the last one only a checkpoint can see)', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, fraction, async (n, f) => {
        const { recs, cp } = await fixture(n);
        const i = at(f, recs.length);
        const isLast = i === recs.length - 1;
        recs.splice(i, 1);
        expect(verifyRecords(recs).ok).toBe(isLast);
        expect(verifyRecords(recs, { checkpoint: cp }).ok).toBe(false);
      }),
      PROPS,
    );
  });

  it('swapping any two distinct records', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, fraction, fraction, async (n, f, g) => {
        const { recs } = await fixture(n);
        const i = at(f, recs.length);
        const j = at(g, recs.length);
        fc.pre(i !== j);
        [recs[i], recs[j]] = [recs[j]!, recs[i]!];
        expect(verifyRecords(recs).ok).toBe(false);
      }),
      PROPS,
    );
  });

  it('replaying any record at any later position', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, fraction, fraction, async (n, f, g) => {
        const { recs } = await fixture(n);
        const i = at(f, recs.length);
        const insertAt = i + 1 + at(g, recs.length - i);
        recs.splice(insertAt, 0, structuredClone(recs[i]!));
        expect(verifyRecords(recs).ok).toBe(false);
      }),
      PROPS,
    );
  });

  it('truncating to any shorter length', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, fraction, async (n, f) => {
        const { recs, cp } = await fixture(n);
        const keep = at(f, recs.length);
        expect(verifyRecords(recs.slice(0, keep), { checkpoint: cp }).ok).toBe(false);
      }),
      PROPS,
    );
  });

  it('editing and re-hashing any record (unkeyed): the next link or the checkpoint breaks', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, fraction, async (n, f) => {
        const { recs, cp } = await fixture(n);
        const i = at(f, recs.length);
        recs[i] = rehash(edit(recs[i]!));
        expect(verifyRecords(recs).ok).toBe(i === recs.length - 1);
        expect(verifyRecords(recs, { checkpoint: cp }).ok).toBe(false);
      }),
      PROPS,
    );
  });

  it('re-forging a keyed chain end to end without the key', async () => {
    await fc.assert(
      fc.asyncProperty(chainLength, fraction, async (n, f) => {
        const key = 'property-test-key';
        const { recs } = await fixture(n, key);
        const i = at(f, recs.length);
        recs[i] = edit(recs[i]!);
        expect(verifyRecords(forgeChain(recs), { key }).ok).toBe(false);
      }),
      PROPS,
    );
  });
});
