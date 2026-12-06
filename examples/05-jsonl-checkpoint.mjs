// A JSON Lines file on disk plus a signed checkpoint kept elsewhere.
// A bare hash chain cannot see records cut off the end; the checkpoint can.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditChain, JsonlStore, verifyRecordsAsync } from '../dist/index.js';

const dir = await mkdtemp(join(tmpdir(), 'chained-audit-example-'));
const path = join(dir, 'audit.jsonl');
const key = 'example-only-key';
try {
  const audit = await AuditChain.open(new JsonlStore(path), { key });
  for (const tool of ['plan', 'read', 'edit', 'test', 'commit']) await audit.append({ tool, args: {} });
  const checkpoint = await audit.checkpoint();
  console.log('checkpoint:', JSON.stringify(checkpoint));

  // Someone removes the last two lines to hide what happened.
  const lines = (await readFile(path, 'utf8')).trimEnd().split('\n');
  await writeFile(path, `${lines.slice(0, 3).join('\n')}\n`);

  const bare = await verifyRecordsAsync(new JsonlStore(path).read(), { key });
  const anchored = await verifyRecordsAsync(new JsonlStore(path).read(), {
    key,
    checkpoint,
    requireSignedCheckpoint: true,
  });
  console.log('without checkpoint:', bare.ok ? 'intact (it cannot tell)' : 'broken');
  console.log('with checkpoint:   ', anchored.ok ? 'intact' : anchored.issues.map((i) => i.message).join('; '));
  assert.equal(bare.ok, true);
  assert.equal(anchored.issues[0].kind, 'truncated');
} finally {
  await rm(dir, { recursive: true, force: true });
}
