import { afterAll, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { countRecordsByBuckets, searchRecordsByFilter, type Viewer } from '../src/records.js';
import { createTestTask } from './task-fixture.js';

/**
 * Счётчики папок (countRecordsByBuckets) против живого Postgres.
 *
 * Главное, что здесь проверяется, — счётчик корзины СОВПАДАЕТ с числом записей,
 * которые вернёт поиск по тому же фильтру. Раньше папки считались на клиенте
 * поверх limit:1000, и на большой базе цифра в меню расходилась с содержимым
 * папки. Тест фиксирует, что расхождения больше нет.
 */
const MARK = `CNT-${Date.now()}`;
const owner: Viewer = { userId: 1, role: 'owner' };

/** Фильтр «только записи этого прогона» — общий для всех корзин. */
const onlyMine = { logic: 'AND', items: [{ field: 'title', op: 'contains', value: MARK }] };

describe('счётчики папок (live Postgres)', () => {
  it('считает корзины одним запросом и сходится с поиском по тому же фильтру', async () => {
    // 2 срочные (bucket=hot) и 1 обычная.
    await createTestTask(`${MARK}-1`, { bucket: 'hot' });
    await createTestTask(`${MARK}-2`, { bucket: 'hot' });
    await createTestTask(`${MARK}-3`, { bucket: 'cold' });

    const hot = { logic: 'AND', items: [{ field: 'data.bucket', op: 'eq', value: 'hot' }] };
    const cold = { logic: 'AND', items: [{ field: 'data.bucket', op: 'eq', value: 'cold' }] };

    const res = await countRecordsByBuckets(owner, {
      objectTypeKey: 'task',
      filter: onlyMine,
      buckets: { hot, cold },
    });

    expect(res.total).toBe(3);
    expect(res.counts.hot).toBe(2);
    expect(res.counts.cold).toBe(1);

    // Та же корзина через поиск обязана дать то же число: если эти две ветки
    // разъедутся, в меню снова появится цифра, которой нет в папке.
    const viaSearch = await searchRecordsByFilter(owner, {
      objectTypeKey: 'task',
      filter: { logic: 'AND', items: [onlyMine, hot] },
      limit: 200,
    });
    expect(viaSearch.meta.total).toBe(res.counts.hot);
    expect(viaSearch.data.length).toBe(res.counts.hot);
  });

  it('пустая корзина даёт 0, а не отсутствующий ключ', async () => {
    const res = await countRecordsByBuckets(owner, {
      objectTypeKey: 'task',
      filter: onlyMine,
      buckets: {
        nothing: { logic: 'AND', items: [{ field: 'data.bucket', op: 'eq', value: 'таких-нет' }] },
      },
    });
    // Ключ должен присутствовать: иначе на клиенте undefined попадёт в вёрстку.
    expect(res.counts).toHaveProperty('nothing');
    expect(res.counts.nothing).toBe(0);
  });

  it('пустой набор корзин не ходит в базу и отдаёт нули', async () => {
    const res = await countRecordsByBuckets(owner, { objectTypeKey: 'task', buckets: {} });
    expect(res.total).toBe(0);
    expect(res.counts).toEqual({});
  });

  it('неизвестный тип объекта → нули, а не ошибка', async () => {
    const res = await countRecordsByBuckets(owner, {
      objectTypeKey: 'такого-типа-нет',
      buckets: { any: { logic: 'AND', items: [] } },
    });
    expect(res.total).toBe(0);
    expect(res.counts.any).toBe(0);
  });

  it('имя корзины не попадает в SQL: инъекция в ключе безопасна', async () => {
    // Ключ подставляется позиционным псевдонимом b0, поэтому кавычки и DROP в
    // имени — обычные символы, а не часть запроса.
    const evil = `x"; DROP TABLE records; --`;
    const res = await countRecordsByBuckets(owner, {
      objectTypeKey: 'task',
      filter: onlyMine,
      buckets: { [evil]: { logic: 'AND', items: [] } },
    });
    expect(res.counts[evil]).toBe(3);

    // Таблица на месте — инъекция не выполнилась.
    const alive = (await pool.query(`SELECT to_regclass('public.records') AS t`)).rows[0] as { t: string | null };
    expect(alive.t).toBe('records');
  });

  it('инъекционный ключ поля внутри корзины отвергается (400)', async () => {
    await expect(
      countRecordsByBuckets(owner, {
        objectTypeKey: 'task',
        buckets: {
          bad: { logic: 'AND', items: [{ field: `data.a'; DELETE FROM records; --`, op: 'eq', value: 1 }] },
        },
      })
    ).rejects.toThrow();
  });

  it('слишком много корзин → 400', async () => {
    const buckets: Record<string, unknown> = {};
    for (let i = 0; i < 21; i++) buckets[`b${i}`] = { logic: 'AND', items: [] };
    await expect(
      countRecordsByBuckets(owner, { objectTypeKey: 'task', buckets })
    ).rejects.toThrow(/корзин/i);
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
