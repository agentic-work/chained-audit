// Runs every numbered example in order; exits non-zero if any fails.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const files = readdirSync(here)
  .filter((f) => /^\d\d-.*\.mjs$/.test(f))
  .sort();
let failed = 0;
for (const f of files) {
  console.log(`\n=== ${f} ===`);
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL(f, import.meta.url))], { stdio: 'inherit' });
  } catch {
    failed++;
    console.error(`FAILED: ${f}`);
  }
}
console.log(`\n${files.length - failed}/${files.length} examples passed`);
process.exit(failed ? 1 : 0);
