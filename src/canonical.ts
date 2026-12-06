/**
 * Canonical JSON: one byte-exact string per value, independent of object key
 * order, runtime locale, or where the value has been (a database jsonb column,
 * a JSONL file, a network hop). The hash of a record is computed over this
 * string, so the rules below ARE the on-disk format; changing any of them
 * changes every hash.
 *
 * Rules:
 * 1. Objects: keys sorted by UTF-16 code unit (plain `Array.prototype.sort`),
 *    never `localeCompare`, whose collation differs between hosts. Properties
 *    whose value is `undefined` are omitted, as in JSON.
 * 2. Strings (values and keys): `JSON.stringify` escaping. Strings that are not
 *    well-formed UTF-16 (a lone surrogate) are rejected: many stores replace
 *    them with U+FFFD on write, which would turn a valid record into a hash
 *    mismatch and make two different inputs hash alike.
 * 3. Numbers: finite only, in ECMAScript shortest round-trip form
 *    (`JSON.stringify`), so `-0` becomes `0` and `1e21` becomes `1e+21`.
 * 4. Values with a `toJSON` method (e.g. `Date`) are replaced by its result
 *    first, as `JSON.stringify` does.
 * 5. Rejected: `undefined` at the top level or in an array, `bigint`,
 *    functions, symbols, cycles, and objects that are not plain objects or
 *    arrays (`Map`, `Set`, class instances). `JSON.stringify` would silently
 *    turn a `Map` into `{}`, so two different maps would share a hash.
 * 6. No whitespace.
 *
 * For every value it accepts, the output is identical to RFC 8785 (JSON
 * Canonicalization Scheme), so a verifier can be written in any language with
 * a JCS library.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export class CanonicalizationError extends TypeError {
  override name = 'CanonicalizationError';
}

function hasToJson(value: object): value is { toJSON: () => unknown } {
  return typeof (value as { toJSON?: unknown }).toJSON === 'function';
}

function quote(value: string, path: string): string {
  if (!value.isWellFormed()) throw new CanonicalizationError(`lone surrogate in string at ${path}`);
  return JSON.stringify(value);
}

/** A primitive's canonical text, or undefined for an object, which the caller walks into. */
function primitive(value: unknown, path: string): string | undefined {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return quote(value, path);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalizationError(`non-finite number at ${path}`);
      return JSON.stringify(value);
    case 'object':
      return undefined;
    default:
      throw new CanonicalizationError(`unsupported ${typeof value} at ${path}`);
  }
}

function walkArray(items: unknown[], path: string, seen: Set<object>): string {
  // Index loop, not .map: .map skips holes, so a sparse array would slip
  // past the undefined check and serialise as invalid JSON ("[1,,3]").
  const parts: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const at = `${path}[${String(i)}]`;
    const item = items[i];
    if (item === undefined) throw new CanonicalizationError(`undefined at ${at}`);
    parts.push(walk(item, at, seen));
  }
  return `[${parts.join(',')}]`;
}

function walkObject(value: object, path: string, seen: Set<object>): string {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new CanonicalizationError(`unsupported non-plain object at ${path}`);
  }
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const v = record[key];
    if (v === undefined) continue;
    const at = `${path}.${key}`;
    parts.push(`${quote(key, at)}:${walk(v, at, seen)}`);
  }
  return `{${parts.join(',')}}`;
}

function walk(input: unknown, path: string, seen: Set<object>): string {
  const value = input !== null && typeof input === 'object' && hasToJson(input) ? input.toJSON() : input;
  const text = primitive(value, path);
  if (text !== undefined) return text;
  const node = value as object;

  if (seen.has(node)) throw new CanonicalizationError(`cycle at ${path}`);
  seen.add(node);
  try {
    return Array.isArray(node) ? walkArray(node as unknown[], path, seen) : walkObject(node, path, seen);
  } finally {
    // Removing on the way out keeps `seen` equal to the current ancestor path,
    // so a value shared by two siblings is accepted and only a true cycle fails.
    seen.delete(node);
  }
}

/** Serialise `value` to canonical JSON. Throws `CanonicalizationError` on unsupported input. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) throw new CanonicalizationError('undefined at $');
  return walk(value, '$', new Set());
}

/**
 * Normalise `value` to the plain JSON value that will actually be stored and
 * hashed (dates become strings, undefined properties disappear, key order is
 * canonical). It is defined as the parse of the canonical string, so the stored
 * value and the hashed bytes describe the same thing by construction.
 */
export function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(canonicalJson(value)) as JsonValue;
}
