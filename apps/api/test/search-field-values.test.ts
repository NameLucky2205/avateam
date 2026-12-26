import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { searchRecords } from '../src/search.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * ⌘K ищет по значениям полей, а не по тексту JSON (GitLab #113, миграция 0204).
 *
 * Индекс строился по data::text: «amount» находил все договоры с суммой,
 * «planfix» — 28 тысяч записей по служебным ключам импорта. Слова-метки
 * уникальны для прогона: чужие записи базы в выдачу не попадут.
 */
const STAMP = Date.now().toString(36);
const word = (name: string): string => `qz${name}${STAMP}`;
const MARK = `SRCHVAL-${STAMP}`;
const SLOW = { timeout: 60000 };
let viewer: Viewer;
let id = 0;

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  const row = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, data)
     SELECT ot.account_id, ot.id, $1, $2::jsonb FROM object_types ot WHERE ot.key = 'task' LIMIT 1
     RETURNING id`,
    [MARK, JSON.stringify({
      [word('key')]: 1500,                               // имя поля — не текст записи
      city: word('value'),                                // значение — текст записи
      phones: [word('phone')],                            // вложенные значения тоже
      _partyImport: { source: word('service') },          // служебный ключ импорта — нет
      _planfixDescription: `<p>${word('desc')}</p>`,      // описание из Planfix — видно в карточке
    })]
  )).rows[0] as { id: number };
  id = Number(row.id);
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE id = $1', [id]);
});

async function finds(q: string): Promise<boolean> {
  const res = await searchRecords(q, viewer, { taskScope: 'all', limit: 50 });
  return res.data.some((h) => h.id === id);
}

describe('поиск по значениям полей', () => {
  it('находит по значению поля и по вложенному значению', SLOW, async () => {
    expect(await finds(word('value'))).toBe(true);
    expect(await finds(word('phone'))).toBe(true);
  });

  it('не находит по имени поля', SLOW, async () => {
    expect(await finds(word('key'))).toBe(false);
  });

  it('не находит по служебным данным импорта', SLOW, async () => {
    expect(await finds(word('service'))).toBe(false);
  });

  it('описание из Planfix по-прежнему ищется', SLOW, async () => {
    expect(await finds(word('desc'))).toBe(true);
  });

  it('совпадение по значению помечено «в полях»', SLOW, async () => {
    const res = await searchRecords(word('value'), viewer, { taskScope: 'all' });
    expect(res.data.find((h) => h.id === id)?.matchedIn).toBe('fields');
  });
});
