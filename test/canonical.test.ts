import { createHash, createHmac } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CanonicalizationError, canonicalJson, checkpointMac, recordHash, toJsonValue } from '../src/index.js';

// Fixed seed: property runs are reproducible on every machine and in CI.
const PROPS = { seed: 0x5eed, numRuns: 300 } as const;

describe('canonical JSON rules', () => {
  it('rejects sparse arrays (holes are undefined) with CanonicalizationError', () => {
    /* eslint-disable no-sparse-arrays */
    const sparse = [1, , 3];
    const nested = { a: [, 'x'] };
    /* eslint-enable no-sparse-arrays */
    expect(() => canonicalJson(sparse)).toThrow(CanonicalizationError);
    expect(() => canonicalJson(sparse)).toThrow('undefined at $[1]');
    expect(() => canonicalJson(new Array(2))).toThrow(CanonicalizationError);
    expect(() => toJsonValue(nested)).toThrow(CanonicalizationError);
  });

  it('sorts keys by UTF-16 code unit at every depth', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 0, y: 1 }], c: null } }))
      .toBe('{"a":{"c":null,"d":[1,{"y":1,"z":0}]},"b":1}');
    expect(canonicalJson({ a: 1, B: 2, é: 3 })).toBe('{"B":2,"a":1,"é":3}');
  });

  it('sorts integer-like keys as strings, not in property-enumeration order', () => {
    expect(canonicalJson({ 9: 'a', 10: 'b', x: 'c' })).toBe('{"10":"b","9":"a","x":"c"}');
  });

  it('matches the RFC 8785 key-ordering example (section 3.2.3)', () => {
    const input = {
      '€': 'Euro Sign',
      '\r': 'Carriage Return',
      'דּ': 'Hebrew Letter Dalet With Dagesh',
      '1': 'One',
      '😀': 'Emoji: Grinning Face',
      '\u0080': 'Control',
      'ö': 'Latin Small Letter O With Diaeresis',
    };
    // Compared as text: JSON.parse would re-enumerate the integer-like key "1" first.
    const order = ['\r', '1', '\u0080', 'ö', '€', '😀', 'דּ'] as const;
    const expected = `{${order.map((k) => `${JSON.stringify(k)}:${JSON.stringify(input[k])}`).join(',')}}`;
    expect(canonicalJson(input)).toBe(expected);
  });

  it('serialises numbers in ECMAScript shortest round-trip form, as RFC 8785 requires', () => {
    const cases: [number, string][] = [
      [-0, '0'],
      [1e21, '1e+21'],
      [1e-7, '1e-7'],
      [0.000001, '0.000001'],
      [333333333.3333332, '333333333.3333332'],
      [9007199254740992, '9007199254740992'],
      [-1.5, '-1.5'],
    ];
    for (const [n, text] of cases) expect(canonicalJson(n)).toBe(text);
  });

  it('escapes strings the way RFC 8785 does', () => {
    const input = '\u0000\b\t\n\f\r"\\\u001f\u007f/é';
    const expected = `${String.raw`"\u0000\b\t\n\f\r\"\\\u001f`}\u007f/é"`;
    expect(canonicalJson(input)).toBe(expected);
  });

  it('allows shared (non-cyclic) references', () => {
    const shared = { x: 1 };
    expect(canonicalJson({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}');
  });

  it('applies toJSON and drops undefined properties', () => {
    expect(toJsonValue({ d: new Date('2026-01-01T00:00:00Z'), u: undefined }))
      .toEqual({ d: '2026-01-01T00:00:00.000Z' });
  });

  it('accepts null-prototype objects', () => {
    const o = Object.assign(Object.create(null) as Record<string, unknown>, { b: 2, a: 1 });
    expect(canonicalJson(o)).toBe('{"a":1,"b":2}');
  });

  it.each([
    ['top-level undefined', undefined, /^undefined at \$$/],
    ['undefined in an array', [1, undefined], /^undefined at \$\[1\]$/],
    ['NaN', { n: Number.NaN }, /non-finite number at \$\.n/],
    ['Infinity', [Infinity], /non-finite/],
    ['bigint', 1n, /unsupported bigint/],
    ['function', { f: () => 1 }, /unsupported function at \$\.f/],
    ['symbol', Symbol('s'), /unsupported symbol/],
    ['Map', { m: new Map([['a', 1]]) }, /non-plain object at \$\.m/],
    ['Set', new Set([1]), /non-plain object/],
    ['class instance', new (class Point { x = 1 })(), /non-plain object/],
    ['lone high surrogate', 'a\ud800', /lone surrogate/],
    ['lone low surrogate in a key', { '\udc00': 1 }, /lone surrogate/],
  ])('rejects %s', (_name, value, message) => {
    expect(() => canonicalJson(value)).toThrow(CanonicalizationError);
    expect(() => canonicalJson(value)).toThrow(message);
  });

  it('names its error, so a caught one says what kind of failure it was', () => {
    expect(() => canonicalJson(undefined)).toThrow(expect.objectContaining({ name: 'CanonicalizationError' }));
  });

  it('rejects cycles', () => {
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(() => canonicalJson(cyc)).toThrow(/cycle at \$\.self/);
  });
});

describe('canonical JSON properties', () => {
  // Reverse object keys at every depth, as a jsonb column or a re-encoder may reorder them.
  const reorder = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(reorder);
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]): [string, unknown] => [k, reorder(x)]).reverse());
    }
    return v;
  };

  it('is independent of key order', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => canonicalJson(reorder(v)) === canonicalJson(v)),
      PROPS,
    );
  });

  it('is a fixed point: re-canonicalising its own parse gives the same bytes', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        const text = canonicalJson(v);
        return canonicalJson(JSON.parse(text)) === text;
      }),
      PROPS,
    );
  });

  it('preserves the value', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        expect(JSON.parse(canonicalJson(v))).toEqual(JSON.parse(JSON.stringify(v)));
      }),
      PROPS,
    );
  });

  it('maps different values to different strings', () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
        fc.pre(!Object.is(a, b));
        const sameValue = JSON.stringify(toJsonValue(a)) === JSON.stringify(toJsonValue(b));
        expect(canonicalJson(a) === canonicalJson(b)).toBe(sameValue);
      }),
      PROPS,
    );
  });
});

describe('format v1 known-answer vectors', () => {
  // Any change to canonicalisation, the domain tag or the hash layout breaks these
  // on purpose: it would invalidate every chain already written.
  const entry = {
    v: 1,
    seq: 0,
    ts: '2026-01-01T00:00:00.000Z',
    prev: null,
    type: 'entry',
    data: { tool: 'read_file', args: { path: 'README.md' } },
  };
  const material =
    '["chained-audit/v1","record",{"data":{"args":{"path":"README.md"},"tool":"read_file"},' +
    '"prev":null,"seq":0,"ts":"2026-01-01T00:00:00.000Z","type":"entry","v":1}]';

  it('hashes exactly the documented material, excluding `hash` itself', () => {
    expect(canonicalJson(['chained-audit/v1', 'record', entry])).toBe(material);
    expect(recordHash(entry)).toBe(createHash('sha256').update(material).digest('hex'));
    expect(recordHash(entry, 'k')).toBe(createHmac('sha256', 'k').update(material).digest('hex'));
    expect(recordHash({ ...entry, hash: 'ignored' })).toBe(recordHash(entry));
  });

  it('pins the v1 digests', () => {
    expect(recordHash(entry)).toBe('485a9ca70398fb71961677c8e16b7170434690e0f35b9308055bdce6b3538e83');
    expect(recordHash(entry, 'k')).toBe('7c5514c7a5405499c3b05b383817acca215d0822429ffe745f73a42382143794');
    const decision = {
      v: 1,
      seq: 1,
      ts: '2026-01-01T00:00:01.000Z',
      prev: recordHash(entry),
      type: 'decision',
      decides: 0,
      outcome: 'approved',
      by: 'alice',
    };
    expect(recordHash(decision)).toBe('bf0f096829ec156d3d5d1e84d9171a45a513a7b645c42366b51741abeab34997');
    const cp = { seq: 0, hash: recordHash(entry), count: 1, ts: '2026-01-01T00:00:02.000Z' };
    expect(checkpointMac(cp, 'k')).toBe('f3b98fdec5dadb5872794438aa9a13dd2df13d18d23c4fd1ed0d33d851c04e06');
  });
});
