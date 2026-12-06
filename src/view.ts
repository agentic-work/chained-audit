import type { JsonValue } from './canonical.js';
import type { AuditRecord } from './types.js';

/** An entry joined with its decision, for display. */
export interface FoldedEntry<T extends JsonValue = JsonValue> {
  seq: number;
  ts: string;
  data: T;
  /** "auto" for entries that were never pending, "pending" while undecided, else the outcome. */
  status: string;
  decidedBy?: string | null;
  decidedAt?: string;
}

/**
 * Join decision records onto the entries they decide. This is a READ view for
 * dashboards and reports; it does not verify anything. Run verify first.
 */
export function foldDecisions<T extends JsonValue = JsonValue>(records: Iterable<AuditRecord<T>>): FoldedEntry<T>[] {
  const out: FoldedEntry<T>[] = [];
  const bySeq = new Map<number, FoldedEntry<T>>();
  for (const r of records) {
    if (r.type === 'entry') {
      const e: FoldedEntry<T> = { seq: r.seq, ts: r.ts, data: r.data, status: r.pending ? 'pending' : 'auto' };
      out.push(e);
      bySeq.set(r.seq, e);
    } else {
      const e = bySeq.get(r.decides);
      if (e?.status === 'pending') {
        e.status = r.outcome;
        e.decidedBy = r.by;
        e.decidedAt = r.ts;
      }
    }
  }
  return out;
}

// C0 controls, DEL and C1 controls (U+0080-U+009F, which include the 8-bit CSI and OSC introducers).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * Make untrusted text safe to print to a terminal: every C0/C1 control
 * character (ESC, BEL, CR, CSI, ...) becomes a visible `\uXXXX` escape, so
 * record contents cannot inject colours, cursor moves or window titles.
 */
export function escapeControl(text: string): string {
  return text.replace(CONTROL, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
