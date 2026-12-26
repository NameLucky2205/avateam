// Повторный прогон миграции ремонта данных в тесте.
//
// Миграции применяются по имени один раз (packages/db/migrate.mjs), и к началу
// тестов в CI уже прогнаны — на базе без подходящих строк. Чтобы проверить сам
// ремонт, тест заводит такие строки и выполняет тот же файл ещё раз: заодно
// это проверка идемпотентности, без которой миграцию выкладывать нельзя.
import { existsSync, readFileSync } from 'node:fs';
import type pg from 'pg';
import { bypassConnect, tx } from '../src/db.js';

const MIGRATIONS = new URL('../../../packages/db/migrations/', import.meta.url);

/** Есть ли отдельный файл миграции (в OSS-сборке схема схлопнута в 0001_baseline.sql). */
export function hasMigration(file: string): boolean {
  return existsSync(new URL(file, MIGRATIONS));
}

/** Текст файла миграции. */
export function migrationSql(file: string): string {
  return readFileSync(new URL(file, MIGRATIONS), 'utf8');
}

/** Выполнить файл миграции целиком одной транзакцией, как migrate.mjs. */
export async function applyMigration(file: string): Promise<void> {
  const sql = migrationSql(file);
  await tx(async (c) => { await c.query(sql); });
}

/**
 * Выполнить только ремонт данных из миграции — с первого вхождения from.
 *
 * Тесты ходят в базу ролью приложения, а не владельцем таблиц: DDL миграции
 * (ALTER TABLE, CREATE INDEX — даже с IF NOT EXISTS) ей запрещён («must be
 * owner of table records», CI 19.10.2026). Схему к началу тестов уже накатил
 * migrate.mjs; проверяем то, что тест и правда проверяет, — заполнение.
 */
export async function applyMigrationFrom(file: string, from: string): Promise<void> {
  const sql = migrationSql(file);
  const at = sql.indexOf(from);
  if (at < 0) throw new Error(`в ${file} нет «${from}»`);
  await tx(async (c) => { await c.query(sql.slice(at)); });
}

/**
 * SQL отката из шапки миграции: строки «--   …» сразу после «Откат:».
 *
 * Шапка — единственное место, где откат записан. Тест выполняет его как есть:
 * так проверяется не копия, а ровно то, что прочтёт человек в день отката.
 */
export function rollbackSql(file: string): string {
  const lines = migrationSql(file).split('\n');
  const start = lines.findIndex((l) => l.startsWith('--') && l.includes('Откат:'));
  if (start < 0) throw new Error(`в шапке ${file} нет «Откат:»`);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('--   ')) break;
    body.push(line.slice(2));
  }
  if (body.length === 0) throw new Error(`в шапке ${file} после «Откат:» нет SQL`);
  return body.join('\n');
}

/**
 * Прогнать проверку в транзакции владельца базы и откатить её.
 *
 * Массовые миграции решения владельца (0205–0209) меняют всё, что подходит под
 * правило, а не только строки теста, и создают журнал отката (CREATE TABLE,
 * COMMENT — права владельца). Поэтому тест идёт соединением владельца (как
 * migrate.mjs на боевом, RLS не мешает) и в конце откатывает транзакцию: база
 * теста остаётся как была, сколько бы подходящих строк в ней ни нашлось.
 */
export async function inRolledBackTx(fn: (c: pg.PoolClient) => Promise<void>): Promise<void> {
  const c = await bypassConnect();
  try {
    await c.query('BEGIN');
    await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}
