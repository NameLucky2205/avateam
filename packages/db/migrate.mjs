// Minimal SQL migration runner: applies migrations/*.sql in lexical order once.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withClient } from './lib.mjs';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

await withClient(async (client) => {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  const applied = new Set(
    (await client.query('SELECT name FROM _migrations')).rows.map((r) => r.name)
  );
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  let count = 0;
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = readFileSync(join(dir, f), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO _migrations (name) VALUES ($1)', [f]);
      await client.query('COMMIT');
      console.log('applied', f);
      count++;
    } catch (e) {
      await client.query('ROLLBACK');
      console.error('failed', f, '->', e.message);
      process.exit(1);
    }
  }
  console.log(count ? `migrations: ${count} applied` : 'migrations: up to date');
});
