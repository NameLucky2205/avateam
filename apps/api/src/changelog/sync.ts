// Перенос записей «Что нового» в базу при старте сервера и выпуск версии.
//
// Старт сервера после выкладки — момент «обновления»: новая запись получает
// deployed_at = сейчас, и окно покажет её тем, кто её ещё не видел. Повторный
// старт без выкладки ничего не меняет: запись уже есть. Текст правится — в
// базе обновляется, момент выкладки остаётся прежним.

import type { Db } from '../db.js';
import type { ChangeEntry } from './entries.js';
import { planRelease, type PendingCounts } from './versioning.js';

export interface SyncResult {
  /** Сколько записей вышло этой выкладкой. */
  added: number;
  /** Выпущенная версия или null — выкладка осталась обновлением. */
  issued: string | null;
}

/** Ключ блокировки: два старта подряд не выпускают одну версию дважды. */
const LOCK_KEY = 'app_changelog_sync';

/**
 * Запись о прошлой версии ложится сразу в неё и «выходит» в день той версии:
 * в окно как новинка она не попадает и в порог новой версии не идёт — её
 * видно на странице «О программе». Версия заводится, если её ещё нет.
 */
async function upsertEntries(db: Db, entries: readonly ChangeEntry[]): Promise<number> {
  let added = 0;
  for (const e of entries) {
    if (e.release) {
      await db.query(
        `INSERT INTO app_releases (version, released_at)
         VALUES ($1, $2::date::timestamp AT TIME ZONE 'UTC') ON CONFLICT (version) DO NOTHING`,
        [e.release.version, e.release.date]
      );
    }
    const res = await db.query(
      `INSERT INTO app_changes (slug, section, kind, text, roles, deployed_at, release_version)
       VALUES ($1, $2, $3, $4, $5::text[], COALESCE($6::date::timestamp AT TIME ZONE 'UTC', now()), $7)
       ON CONFLICT (slug) DO UPDATE
         SET section = EXCLUDED.section, kind = EXCLUDED.kind, text = EXCLUDED.text, roles = EXCLUDED.roles
       RETURNING (xmax = 0) AS inserted`,
      [e.slug, e.section, e.kind, e.text, e.roles, e.release?.date ?? null, e.release?.version ?? null]
    );
    if ((res.rows[0] as { inserted: boolean } | undefined)?.inserted && !e.release) added += 1;
  }
  return added;
}

async function pendingCounts(db: Db): Promise<PendingCounts> {
  const rows = (await db.query(
    `SELECT kind, count(*)::int AS n FROM app_changes WHERE release_version IS NULL GROUP BY kind`
  )).rows as { kind: 'new' | 'fix'; n: number }[];
  return {
    new: rows.find((r) => r.kind === 'new')?.n ?? 0,
    fix: rows.find((r) => r.kind === 'fix')?.n ?? 0,
  };
}

/**
 * То же внутри уже открытой транзакции (её держит вызывающий): перенести
 * записи и, если порция набралась или подняли тему, выпустить версию — все
 * невыпущенные записи входят в неё.
 */
export async function syncChangelogIn(db: Db, entries: readonly ChangeEntry[], baseVersion: string): Promise<SyncResult> {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [LOCK_KEY]);
  const added = await upsertEntries(db, entries);
  const issued = (await db.query('SELECT version FROM app_releases')).rows.map((r) => String(r.version));
  const version = planRelease({ base: baseVersion, issued, pending: await pendingCounts(db) });
  if (version) {
    await db.query('INSERT INTO app_releases (version) VALUES ($1)', [version]);
    await db.query('UPDATE app_changes SET release_version = $1 WHERE release_version IS NULL', [version]);
  }
  return { added, issued: version };
}

/** Перенос и выпуск одной транзакцией. db — отдельное подключение: BEGIN/COMMIT идут через него. */
export async function syncChangelog(db: Db, entries: readonly ChangeEntry[], baseVersion: string): Promise<SyncResult> {
  await db.query('BEGIN');
  try {
    const result = await syncChangelogIn(db, entries, baseVersion);
    await db.query('COMMIT');
    return result;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}
