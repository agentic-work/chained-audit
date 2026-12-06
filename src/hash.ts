import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJson } from './canonical.js';
import { FORMAT_VERSION, type Checkpoint } from './types.js';

/**
 * Optional secret. Without a key, hashes are plain SHA-256 and anyone can
 * recompute them, so a wholesale rewrite of the log is only caught by comparing
 * against a checkpoint held elsewhere. With a key, hashes are HMAC-SHA256 and
 * an attacker who can write the log but cannot read the key cannot forge links.
 */
export type HashKey = string | Uint8Array | undefined;

const DOMAIN = `chained-audit/v${FORMAT_VERSION}`;

function digest(material: string, key: HashKey): string {
  if (key === undefined) return createHash('sha256').update(material, 'utf8').digest('hex');
  return createHmac('sha256', key).update(material, 'utf8').digest('hex');
}

/**
 * Hash of a record: a digest over the canonical JSON of EVERY field except
 * `hash` itself, behind a domain tag.
 *
 * Two properties matter here:
 * - Nothing about the record is left out. Adding, removing or editing any
 *   field (including ones the format does not define) changes the digest.
 * - The material is structured JSON, not a delimiter-joined string. Joining
 *   fields with a separator such as "|" is ambiguous: a value containing the
 *   separator can shift content across a field boundary so two different
 *   records share a digest.
 */
export function recordHash(record: Record<string, unknown>, key?: HashKey): string {
  const body: Record<string, unknown> = {};
  for (const k of Object.keys(record)) if (k !== 'hash') body[k] = record[k];
  return digest(canonicalJson([DOMAIN, 'record', body]), key);
}

export function checkpointMac(
  cp: Pick<Checkpoint, 'seq' | 'hash' | 'count' | 'ts'>,
  key: Exclude<HashKey, undefined>,
): string {
  return digest(canonicalJson([DOMAIN, 'checkpoint', cp.seq, cp.hash, cp.count, cp.ts]), key);
}

/** Constant-time comparison of two digests. Non-strings and different lengths are unequal, never an exception. */
export function digestEquals(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  // Compared as bytes: two strings of equal `.length` can differ in UTF-8 length,
  // and timingSafeEqual throws on buffers of different sizes.
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}
