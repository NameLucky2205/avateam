import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { countRecordsByBuckets, searchRecordsByFilter, type Viewer } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Контракт умных папок: формы условий, которые шлёт экран «Задачи»
 * (apps/web/src/tasks/task-folders.ts), исполняются НАСТОЯЩИМ Postgres.
 *
 * Браузерные тесты доказывают, что папки отбирают то же, что отбирали прежние
 * предикаты, но исполняют DSL самодельным интерпретатором. Здесь проверяются
 * ровно те места, где интерпретатор мог разойтись с базой:
 *   - булев флаг в JSONB сравнивается со строкой ('true'), а не с boolean;
 *   - «флаг выключен ИЛИ отсутствует» — задачи без ключа не должны выпадать
 *     (NULL <> 'true' в SQL не истинно);
 *   - «не завершена» включает задачи вообще без статуса.
 * Плюс главное свойство: счётчик папки равен числу записей в ней.
 */
const MARK = `FDSL-${Date.now()}`;
const owner: Viewer = { userId: 1, role: 'owner', isStaff: true };
// Папки проверяют DSL, а не личный срез задач: смотрим все задачи аккаунта.


const onlyMine = { logic: 'AND', items: [{ field: 'title', op: 'contains', value: MARK }] };

/** «Флаг выключен ИЛИ отсутствует» — как его строит task-folders.flagOff(). */
const somedayOff = {
  logic: 'OR',
  items: [
    { field: 'data.someday', op: 'is_null' },
    { field: 'data.someday', op: 'ne', value: 'true' },
  ],
};
const somedayOn = { field: 'data.someday', op: 'eq', value: 'true' };

let statuslessId = 0;

beforeAll(async () => {
  const actorId = await testActorId();
  await createTestTask(`${MARK}-обычная`);
  await createTestTask(`${MARK}-отложенная`, { someday: true });
  await createTestTask(`${MARK}-снятая-с-отложенных`, { someday: false });

  // Задача без статуса: так выглядят импортированные записи. Прежний предикат
  // считал их незавершёнными, и они попадали во «Все».
  const acc = (await pool.query('SELECT account_id FROM users WHERE id=$1', [actorId])).rows[0].account_id;
  const ot = (await pool.query(
    "SELECT id FROM object_types WHERE account_id=$1 AND key='task'", [acc]
  )).rows[0].id;
  statuslessId = Number(
    (await pool.query(
      `INSERT INTO records (account_id, object_type_id, title, status_id, author_id, data)
       VALUES ($1,$2,$3,NULL,$4,'{}'::jsonb) RETURNING id`,
      [acc, ot, `${MARK}-без-статуса`, actorId]
    )).rows[0].id
  );
});

describe('контракт умных папок против Postgres', () => {
  it('булев флаг в JSONB находится сравнением со строкой', async () => {
    const res = await searchRecordsByFilter(owner, {
      objectTypeKey: 'task', taskScope: 'all',
      filter: { logic: 'AND', items: [onlyMine, somedayOn] },
      limit: 200,
    });
    expect(res.meta.total).toBe(1);
    expect(res.data[0].title).toContain('отложенная');
  });

  it('«выключен ИЛИ отсутствует» не теряет задачи без ключа', async () => {
    // Здесь и была бы ловушка: голое `ne 'true'` вернуло бы только задачу с
    // someday:false, потеряв обе, у которых ключа нет вовсе.
    const res = await searchRecordsByFilter(owner, {
      objectTypeKey: 'task', taskScope: 'all',
      filter: { logic: 'AND', items: [onlyMine, somedayOff] },
      limit: 200,
    });
    const titles = res.data.map((r: { title: string }) => r.title);
    expect(titles).toEqual(expect.arrayContaining([
      `${MARK}-обычная`,
      `${MARK}-снятая-с-отложенных`,
      `${MARK}-без-статуса`,
    ]));
    expect(titles).not.toContain(`${MARK}-отложенная`);
  });

  it('«не завершена» через OR со status is_null видит задачу без статуса', async () => {
    const openKeys = (await pool.query(
      `SELECT s.key FROM statuses s
         JOIN status_sets ss ON ss.id = s.status_set_id
        WHERE s.active = true`
    )).rows.map((r: { key: string }) => r.key);

    const open = {
      logic: 'OR',
      items: [
        { field: 'status', op: 'is_null' },
        { field: 'status', op: 'in', value: openKeys },
      ],
    };
    const res = await searchRecordsByFilter(owner, {
      objectTypeKey: 'task', taskScope: 'all',
      filter: { logic: 'AND', items: [onlyMine, open] },
      limit: 200,
    });
    expect(res.data.some((r: { id: number }) => r.id === statuslessId)).toBe(true);
  });

  it('счётчик папки равен числу записей в ней', async () => {
    // Корзина — всегда ГРУППА (logic+items), а не голое условие: compileFilter
    // требует items[] на верхнем уровне. folderFilter() в клиенте так и делает.
    const buckets = {
      someday: { logic: 'AND', items: [somedayOn] },
      notSomeday: { logic: 'AND', items: [somedayOff] },
    };
    const counts = await countRecordsByBuckets(owner, {
      objectTypeKey: 'task', taskScope: 'all', filter: onlyMine, buckets,
    });

    for (const [name, bucket] of Object.entries(buckets)) {
      const list = await searchRecordsByFilter(owner, {
        objectTypeKey: 'task', taskScope: 'all',
        filter: { logic: 'AND', items: [onlyMine, bucket] },
        limit: 200,
      });
      // Ровно то свойство, ради которого папки уехали на сервер: цифра в меню
      // и содержимое папки считаются одним и тем же условием.
      expect({ name, n: counts.counts[name] }).toEqual({ name, n: list.meta.total });
      expect(list.data.length).toBe(list.meta.total);
    }
    expect(counts.total).toBe(4);
  });
});

afterAll(async () => {
  try {
    await pool.query(`DELETE FROM records WHERE title LIKE '%' || $1 || '%'`, [MARK]);
  } catch {
    /* ignore cleanup failure */
  }
  await pool.end();
});
