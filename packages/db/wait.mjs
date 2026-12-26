// Wait until Postgres accepts connections (used by db:reset / dev).
import { pool } from './lib.mjs';

const deadline = Date.now() + 60_000;
for (;;) {
  const p = pool();
  try {
    await p.query('SELECT 1');
    await p.end();
    console.log('postgres ready');
    process.exit(0);
  } catch (e) {
    await p.end().catch(() => {});
    if (Date.now() > deadline) {
      console.error('postgres not ready:', e.message);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
