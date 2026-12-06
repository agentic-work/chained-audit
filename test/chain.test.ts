import { existsSync } from 'node:fs';
import { mkdtemp, open, readFile, rm, writeFile, appendFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuditChain,
  CanonicalizationError,
  ChainIntegrityError,
  ChainWriteError,
  JsonlStore,
  MemoryStore,
  foldDecisions,
  verifyCheckpoint,
  verifyRecords,
  verifyRecordsAsync,
  type AuditRecord,
  type AuditStore,
  type Checkpoint,
  type EntryRecord,
} from '../src/index.js';
import { escapeControl } from '../src/view.js';
import { buildChain, fakeClock, kinds } from './helpers.js';

describe('AuditChain writer', () => {
  it('rejects a sparse array at append with CanonicalizationError and writes nothing', async () => {
    const store = new MemoryStore();
    const chain = await AuditChain.open(store);
    // eslint-disable-next-line no-sparse-arrays
    await expect(chain.append([1, , 3] as never)).rejects.toThrow(CanonicalizationError);
    expect(store.records).toHaveLength(0);
  });

  it('serialises concurrent appends into one unforked chain', async () => {
    const store = new MemoryStore();
    const chain = await AuditChain.open(store);
    await Promise.all(Array.from({ length: 50 }, (_, i) => chain.append({ tool: 't', args: { i } })));
    const r = verifyRecords(store.records);
    expect(r.ok).toBe(true);
    expect(r.checked).toBe(50);
    expect(store.records.map((x) => x.seq)).toEqual([...Array(50).keys()]);
  });

  it('resumes at the tip when reopened', async () => {
    const { store } = await buildChain(4);
    const again = await AuditChain.open(store, { now: fakeClock('2026-02-01T00:00:00.000Z') });
    await again.append({ tool: 'more', args: {} });
    expect(verifyRecords(store.records).ok).toBe(true);
  });

  it('refuses to extend a broken chain', async () => {
    const { store } = await buildChain(4);
    store.records.splice(1, 1);
    await expect(AuditChain.open(store)).rejects.toBeInstanceOf(ChainIntegrityError);
  });

  it('does not advance the tip when the store write fails, and stops writing', async () => {
    let fail = false;
    const inner = new MemoryStore();
    const flaky: AuditStore = {
      read: () => inner.read(),
      append: async (r) => {
        if (fail) throw new Error('disk full');
        await inner.append(r);
      },
    };
    const chain = await AuditChain.open(flaky);
    await chain.append({ tool: 'a', args: {} });
    fail = true;
    await expect(chain.append({ tool: 'b', args: {} })).rejects.toBeInstanceOf(ChainWriteError);
    fail = false;
    await expect(chain.append({ tool: 'c', args: {} })).rejects.toBeInstanceOf(ChainWriteError);
    expect(chain.head.seq).toBe(0);
    expect(verifyRecords(inner.records).ok).toBe(true);
  });

  it('decides a pending entry exactly once', async () => {
    const chain = await AuditChain.open(new MemoryStore());
    const e = await chain.append({ tool: 'deploy', args: {} }, { pending: true });
    expect(chain.pending()).toEqual([e.seq]);
    await chain.decide(e.seq, 'approved', 'alice');
    expect(chain.pending()).toEqual([]);
    await expect(chain.decide(e.seq, 'denied')).rejects.toThrow(/not a pending entry/);
    await expect(chain.decide(99, 'denied')).rejects.toThrow(/not a pending entry/);
  });

  it('rejects a decision its own verifier would reject, without writing it', async () => {
    const store = new MemoryStore();
    const chain = await AuditChain.open(store);
    const e = await chain.append({ tool: 'deploy', args: {} }, { pending: true });
    await expect(chain.decide(e.seq, '')).rejects.toThrow(TypeError);
    await expect(chain.decide(e.seq, 'approved', 42 as unknown as string)).rejects.toThrow(/by must be/);
    expect(store.records).toHaveLength(1);
    await chain.decide(e.seq, 'approved', null);
    expect(verifyRecords(store.records).ok).toBe(true);
  });

  it('resumes time from the stored chain when the clock is behind it', async () => {
    const { store } = await buildChain(3);
    const last = store.records[store.records.length - 1]!.ts;
    const again = await AuditChain.open(store, { now: () => new Date('2020-01-01T00:00:00.000Z') });
    const r = await again.append({ late: true });
    expect(r.ts).toBe(last);
    expect(verifyRecords(store.records).ok).toBe(true);
  });

  it('rejects data with no faithful JSON form before touching the chain', async () => {
    const store = new MemoryStore();
    const chain = await AuditChain.open(store);
    await expect(chain.append({ n: Number.NaN })).rejects.toThrow(/non-finite/);
    await expect(chain.append({ f: () => 1 } as never)).rejects.toThrow(/unsupported function/);
    await expect(chain.append({ m: new Map() } as never)).rejects.toThrow(/non-plain object/);
    expect(store.records).toHaveLength(0);
    await chain.append({ ok: true });
    expect(verifyRecords(store.records).ok).toBe(true);
  });

  it('keeps timestamps non-decreasing when the wall clock goes backwards', async () => {
    const times = ['2026-01-01T00:00:05.000Z', '2026-01-01T00:00:01.000Z'];
    const store = new MemoryStore();
    const chain = await AuditChain.open(store, { now: () => new Date(times.shift() ?? '2026-01-01T00:00:00.000Z') });
    await chain.append({ a: 1 });
    await chain.append({ a: 2 });
    expect(verifyRecords(store.records).ok).toBe(true);
  });

  it('signs checkpoints with the chain key', async () => {
    const { chain } = await buildChain(3, 'k');
    const cp = await chain.checkpoint();
    expect(verifyCheckpoint(cp, 'k')).toBe(true);
    expect(verifyCheckpoint(cp, 'other')).toBe(false);
    expect(verifyCheckpoint({ ...cp, seq: 0, count: 1 }, 'k')).toBe(false);
  });

  it('verifyCheckpoint returns false for a malformed checkpoint instead of throwing', async () => {
    const { chain } = await buildChain(3, 'k');
    const cp = await chain.checkpoint();
    expect(verifyCheckpoint({ ...cp, mac: 'é'.repeat(64) }, 'k')).toBe(false);
    expect(verifyCheckpoint({ ...cp, seq: Number.NaN }, 'k')).toBe(false);
    // JavaScript callers can pass an explicit undefined mac, which the type rules out.
    expect(verifyCheckpoint({ ...cp, mac: undefined } as unknown as Checkpoint, 'k')).toBe(false);
  });

  it('verify() uses the chain key', async () => {
    const { chain } = await buildChain(3, 'k');
    expect((await chain.verify()).ok).toBe(true);
  });

  it('reopens a keyed chain with its key, and refuses it without', async () => {
    const { store } = await buildChain(3, 'k');
    expect((await AuditChain.open(store, { key: 'k' })).head.seq).toBe(3);
    await expect(AuditChain.open(store)).rejects.toBeInstanceOf(ChainIntegrityError);
  });

  it('names the first issue when it refuses a broken chain', async () => {
    const { store } = await buildChain(4);
    store.records.splice(1, 1);
    const err = await AuditChain.open(store).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChainIntegrityError);
    expect(err).toMatchObject({
      name: 'ChainIntegrityError',
      message: 'audit chain failed verification: seq-gap: seq jumps from 0 to 2: 1 record(s) missing',
    });
  });

  it('describes a failed result that lists no issue', async () => {
    const { store } = await buildChain(4);
    const result = verifyRecords(store.records.slice(1), { maxIssues: 0 });
    const err = new ChainIntegrityError(result);
    expect(err.message).toBe('audit chain failed verification: unknown issue');
    expect(err.result).toBe(result);
  });

  it.each([
    ['an Error', new Error('disk full')],
    ['a string', 'disk full'],
  ])('reports a store that throws %s, keeping it as the cause', async (_name, thrown: unknown) => {
    const store: AuditStore = {
      read: () => new MemoryStore().read(),
      append: async () => {
        throw thrown;
      },
    };
    const chain = await AuditChain.open(store);
    const err = await chain.append({ a: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChainWriteError);
    expect(err).toMatchObject({ name: 'ChainWriteError', message: 'store append failed at seq 0: disk full' });
    expect((err as Error).cause).toBe(thrown);
  });

  it('lists pending entries in seq order even when the stored order is not', async () => {
    const store = new MemoryStore();
    const chain = await AuditChain.open(store, { now: fakeClock() });
    await chain.append({ a: 0 }, { pending: true });
    await chain.append({ a: 1 }, { pending: true });
    store.records.reverse();
    const reopened = await AuditChain.open(store, { verifyOnOpen: false });
    expect(reopened.pending()).toEqual([0, 1]);
  });

  it('does not treat an entry appended without pending as awaiting a decision', async () => {
    const chain = await AuditChain.open(new MemoryStore());
    const e = await chain.append({ tool: 'read', args: {} });
    expect(chain.pending()).toEqual([]);
    await expect(chain.decide(e.seq, 'approved')).rejects.toThrow(`seq ${e.seq} is not a pending entry`);
  });

  it('rejects a non-string outcome without writing it', async () => {
    const store = new MemoryStore();
    const chain = await AuditChain.open(store);
    const e = await chain.append({ tool: 'deploy', args: {} }, { pending: true });
    await expect(chain.decide(e.seq, 42 as unknown as string))
      .rejects.toThrow(new TypeError('outcome must be a non-empty string'));
    expect(store.records).toHaveLength(1);
  });
});

describe('segments', () => {
  it('accepts a decision for a pending entry that was open at the anchor', async () => {
    const store = new MemoryStore();
    const chain = await AuditChain.open(store, { now: fakeClock() });
    await chain.append({ a: 0 });
    const p = await chain.append({ a: 1 }, { pending: true });
    await chain.append({ a: 2 });
    await chain.decide(p.seq, 'approved');
    const tail = store.records.slice(3);
    const start = { seq: 3, prev: store.records[2]!.hash };
    expect(kinds(verifyRecords(tail, { start }))).toEqual(['orphan-decision']);
    expect(verifyRecords(tail, { start: { ...start, open: [p.seq] } }).ok).toBe(true);
  });

  it('starts an empty segment at its anchor', async () => {
    const { store: archive } = await buildChain(4);
    const anchor = archive.records[4]!;
    const start = { seq: 5, prev: anchor.hash };
    const store = new MemoryStore();
    const chain = await AuditChain.open(store, { start, now: fakeClock('2026-02-01T00:00:00.000Z') });
    const first = await chain.append({ resumed: true });
    expect(first).toMatchObject({ seq: 5, prev: anchor.hash });
    expect(verifyRecords(store.records, { start }).ok).toBe(true);
  });

  it('continues a one-record segment from that record', async () => {
    const { store: archive } = await buildChain(5);
    const start = { seq: 5, prev: archive.records[4]!.hash };
    const store = new MemoryStore(archive.records.slice(5, 6));
    const chain = await AuditChain.open(store, { start, now: fakeClock('2026-02-01T00:00:00.000Z') });
    const next = await chain.append({ more: true });
    expect(next).toMatchObject({ seq: 6, prev: store.records[0]!.hash });
    expect(verifyRecords(store.records, { start }).ok).toBe(true);
  });
});

describe('foldDecisions', () => {
  it('joins decisions onto their entries', async () => {
    const { store } = await buildChain(3);
    const view = foldDecisions(store.records);
    expect(view.map((e) => e.status)).toEqual(['auto', 'auto', 'denied']);
    expect(view[2]!.decidedBy).toBe('reviewer');
  });

  it('keeps the first decision and ignores decisions for entries that are not pending', async () => {
    const { store } = await buildChain(3);
    const decided = store.records[3]!;
    const extra: AuditRecord[] = [
      { ...decided, seq: 4, outcome: 'approved', by: 'mallory' } as AuditRecord,
      { ...decided, seq: 5, decides: 0, outcome: 'approved', by: 'mallory' } as AuditRecord,
      { ...decided, seq: 6, decides: 99, outcome: 'approved', by: 'mallory' } as AuditRecord,
    ];
    const view = foldDecisions([...store.records, ...extra]);
    expect(view.map((e) => [e.status, e.decidedBy])).toEqual([
      ['auto', undefined],
      ['auto', undefined],
      ['denied', 'reviewer'],
    ]);
  });
});

describe('escapeControl', () => {
  const hex = (c: number) => `\\u${c.toString(16).padStart(4, '0')}`;

  it('escapes every C0 control, DEL and every C1 control, and nothing else in U+0000-U+00FF', () => {
    for (let c = 0; c <= 0xff; c++) {
      const isControl = c <= 0x1f || (c >= 0x7f && c <= 0x9f);
      expect(escapeControl(String.fromCharCode(c))).toBe(isControl ? hex(c) : String.fromCharCode(c));
    }
  });

  it('neutralises an escape sequence inside text and leaves the rest as it was', () => {
    expect(escapeControl('ok \u001b[31mred\u0007 é 😀')).toBe('ok \\u001b[31mred\\u0007 é 😀');
  });
});

describe('JsonlStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'chained-audit-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('creates a missing parent directory on first append', async () => {
    const path = join(dir, 'a', 'b', 'audit.jsonl');
    const chain = await AuditChain.open(new JsonlStore(path));
    await chain.append({ first: true });
    await chain.append({ second: true });
    expect((await readFile(path, 'utf8')).trimEnd().split('\n')).toHaveLength(2);
  });

  it('a torn final line blocks reopening instead of being repaired or skipped', async () => {
    const path = join(dir, 'audit.jsonl');
    const chain = await AuditChain.open(new JsonlStore(path));
    await chain.append({ i: 0 });
    await appendFile(path, '{"v":1,"se');
    await expect(AuditChain.open(new JsonlStore(path))).rejects.toBeInstanceOf(ChainIntegrityError);
  });

  it('round-trips a chain through a file', async () => {
    const store = new JsonlStore(join(dir, 'sub', 'audit.jsonl'));
    const chain = await AuditChain.open(store);
    for (let i = 0; i < 5; i++) await chain.append({ tool: 'x', args: { i } });
    expect((await verifyRecordsAsync(store.read())).ok).toBe(true);
    expect((await AuditChain.open(store)).head.seq).toBe(4);
  });

  it('a missing file is an empty chain', async () => {
    const r = await verifyRecordsAsync(new JsonlStore(join(dir, 'nope.jsonl')).read());
    expect(r).toMatchObject({ ok: true, checked: 0 });
  });

  it('reports a torn or hand-edited line with its line number', async () => {
    const path = join(dir, 'audit.jsonl');
    const chain = await AuditChain.open(new JsonlStore(path));
    for (let i = 0; i < 3; i++) await chain.append({ i });
    await appendFile(path, '{"v":1,"seq":3,"ts');
    const r = await verifyRecordsAsync(new JsonlStore(path).read());
    expect(r.issues).toEqual([
      { kind: 'malformed', index: 3, line: 4, message: 'line is not valid JSON (torn write or manual edit)' },
    ]);
  });

  it('reports an empty or whitespace-only line in place instead of skipping it', async () => {
    const path = join(dir, 'audit.jsonl');
    const chain = await AuditChain.open(new JsonlStore(path));
    await chain.append({ i: 0 });
    await appendFile(path, '\n \t\n');
    expect((await verifyRecordsAsync(new JsonlStore(path).read())).issues).toEqual([
      { kind: 'malformed', index: 1, line: 2, message: 'blank line' },
      { kind: 'malformed', index: 2, line: 3, message: 'blank line' },
    ]);
  });

  // A NUL byte makes Node reject the path itself, the same way on every OS: a portable open error that is not ENOENT.
  it('an open error other than a missing file is thrown, not read as an empty chain', async () => {
    const first = new JsonlStore(join(dir, 'bad\0name.jsonl')).read()[Symbol.asyncIterator]().next();
    await expect(first).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
  });

  it('an append error other than a missing directory is thrown without creating directories', async () => {
    const parent = join(dir, 'never-created');
    const store = new JsonlStore(join(parent, 'bad\0name.jsonl'));
    const { store: source } = await buildChain(1);
    await expect(store.append(source.records[0]!)).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
    expect(existsSync(parent)).toBe(false);
  });

  describe('file handles', () => {
    let proto: FileHandle;
    beforeEach(async () => {
      const probe = await open(join(dir, 'probe'), 'w');
      proto = Object.getPrototypeOf(probe) as FileHandle;
      await probe.close();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('syncs every append to disk by default, and none with fsync: false', async () => {
      const datasync = vi.spyOn(proto, 'datasync');
      const { store: source } = await buildChain(2);
      const [a, b] = source.records;
      const synced = new JsonlStore(join(dir, 'synced.jsonl'));
      await synced.append(a!);
      await synced.append(b!);
      expect(datasync).toHaveBeenCalledTimes(2);
      datasync.mockClear();
      const unsynced = new JsonlStore(join(dir, 'unsynced.jsonl'), { fsync: false });
      await unsynced.append(a!);
      expect(datasync).not.toHaveBeenCalled();
      expect(await readFile(join(dir, 'unsynced.jsonl'), 'utf8')).toBe(`${JSON.stringify(a)}\n`);
    });

    it('closes the file after each append', async () => {
      const write = vi.spyOn(proto, 'write');
      const chain = await AuditChain.open(new JsonlStore(join(dir, 'audit.jsonl')));
      await chain.append({ i: 0 });
      const handle = write.mock.contexts[0] as FileHandle;
      expect(handle.fd).toBe(-1);
    });

    it('closes the file when the reader stops early', async () => {
      const path = join(dir, 'audit.jsonl');
      const chain = await AuditChain.open(new JsonlStore(path));
      for (let i = 0; i < 3; i++) await chain.append({ i });
      // `close` is an own property of each handle, so the handle is caught where the store streams from it.
      const stream = vi.spyOn(proto, 'createReadStream');
      const reader = new JsonlStore(path).read()[Symbol.asyncIterator]();
      expect((await reader.next()).value).toMatchObject({ seq: 0 });
      await reader.return?.();
      const handle = stream.mock.contexts[0] as FileHandle;
      // A FileHandle reports fd -1 once it is closed; the close completes asynchronously.
      await vi.waitFor(() => {
        expect(handle.fd).toBe(-1);
      });
    });
  });

  it('detects a line deleted from the file', async () => {
    const path = join(dir, 'audit.jsonl');
    const chain = await AuditChain.open(new JsonlStore(path));
    for (let i = 0; i < 4; i++) await chain.append({ i });
    const lines = (await readFile(path, 'utf8')).split('\n');
    lines.splice(1, 1);
    await writeFile(path, lines.join('\n'));
    expect(kinds(await verifyRecordsAsync(new JsonlStore(path).read()))).toContain('seq-gap');
  });

  it('detects an edit made with a text editor', async () => {
    const path = join(dir, 'audit.jsonl');
    const chain = await AuditChain.open(new JsonlStore(path));
    await chain.append({ decision: 'denied' });
    await writeFile(path, (await readFile(path, 'utf8')).replace('denied', 'approved'));
    const recs: AuditRecord[] = [];
    for await (const r of new JsonlStore(path).read()) recs.push(r as AuditRecord);
    expect((recs[0] as EntryRecord).data).toEqual({ decision: 'approved' });
    expect(kinds(verifyRecords(recs))).toEqual(['hash-mismatch']);
  });
});
