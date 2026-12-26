// Shared helpers for db scripts (plain Node, no TS build needed).
import pg from 'pg';
import { loadRootEnv } from './load-env.mjs';

loadRootEnv();

export const DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://avateam:avateam@localhost:5544/avateam';

export function pool() {
  // keepAlive — против тихого обрыва простаивающего соединения прокси/файрволом
  // за долгие прогоны (импорт комментариев простаивает 1-2с между сетевыми вызовами).
  return new pg.Pool({ connectionString: DATABASE_URL, keepAlive: true });
}

export async function withClient(fn) {
  const p = pool();
  const client = await p.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
    await p.end();
  }
}
