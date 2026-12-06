import { mkdir, open, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import type { AuditRecord } from '../types.js';
import { UnreadableRecord, type AuditStore } from './store.js';

export interface JsonlStoreOptions {
  /**
   * fsync after every append (default true). Turning it off is faster but a
   * power loss can drop the newest records, which verify will then report as
   * truncation against any checkpoint taken after them.
   */
  fsync?: boolean;
}

/**
 * Append-only JSON Lines file: one record per line, never rewritten.
 *
 * Single writer only. Two processes appending to the same file will fork the
 * chain (both link to the same tip); verify will catch it, but nothing here
 * prevents it. Put one writer in front of the file, or use a database store
 * with a unique constraint on `seq`.
 *
 * A crash mid-write can leave a torn final line. It is reported as
 * `malformed` and `AuditChain.open` refuses the file until an operator removes
 * that line: the store never repairs a log on its own, because an automatic
 * "repair" is indistinguishable from tampering.
 */
export class JsonlStore implements AuditStore {
  readonly path: string;
  private readonly fsync: boolean;

  constructor(path: string, options: JsonlStoreOptions = {}) {
    this.path = path;
    this.fsync = options.fsync ?? true;
  }

  async *read(): AsyncIterable<unknown> {
    let handle: FileHandle;
    try {
      handle = await open(this.path, 'r');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // no log yet = empty chain
      throw err;
    }
    const stream = handle.createReadStream({ encoding: 'utf8' });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      let n = 0;
      for await (const line of lines) {
        n++;
        if (line.trim() === '') {
          yield new UnreadableRecord('blank line', n);
          continue;
        }
        try {
          yield JSON.parse(line) as unknown;
        } catch {
          yield new UnreadableRecord('line is not valid JSON (torn write or manual edit)', n);
        }
      }
    } finally {
      // A consumer that stops early (verify hit maxIssues, a `break`) must not leak the descriptor.
      lines.close();
      stream.destroy();
    }
  }

  // Opening per append keeps the store free of a handle lifecycle callers must
  // manage; the cost is small next to the fsync that follows.
  async append(record: AuditRecord): Promise<void> {
    const handle = await this.openForAppend();
    try {
      await handle.write(`${JSON.stringify(record)}\n`);
      if (this.fsync) await handle.datasync();
    } finally {
      await handle.close();
    }
  }

  /** The parent directory is created only when it is missing, not on every append. */
  private async openForAppend(): Promise<FileHandle> {
    try {
      return await open(this.path, 'a');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    await mkdir(dirname(this.path), { recursive: true });
    return open(this.path, 'a');
  }
}
