import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId, getObjectTypeByKey } from '../src/metamodel.js';
import { getFunnel, type Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

it('воронка сделок применяет фильтр во всех разрезах, считает прогноз и исключает дубль', async () => {
  const viewer: Viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  const acc = await accountId();
  const deal = await getObjectTypeByKey('deal');
  if (!deal) throw new Error('В тестовом аккаунте нет типа «Сделка»');
  const stage = (await pool.query<{ id: number; key: string }>(
    `SELECT id, key FROM statuses
      WHERE status_set_id = $1 AND active AND outcome IS NULL AND key NOT IN ('won', 'lost')
      ORDER BY position, id LIMIT 1`, [deal.status_set_id],
  )).rows[0];
  if (!stage) throw new Error('В тестовой воронке нет рабочего этапа');
  const probabilityKey = deal.fields.find((f) => f.key === 'probability' || /^вероятность/i.test(f.name))?.key ?? 'probability';
  const title = `FNL-FILTER-${randomUUID()}`;
  const ids: number[] = [];
  const insert = async (data: Record<string, unknown>): Promise<number> => {
    const row = (await pool.query(
      `INSERT INTO records (account_id, object_type_id, status_id, title, data)
       VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
      [acc, deal.id, stage.id, title, JSON.stringify(data)],
    )).rows[0];
    const id = Number(row.id);
    ids.push(id);
    return id;
  };

  try {
    const original = await insert({ source: 'Сайт', amount: '1 200', [probabilityKey]: '25,5' });
    await insert({ source: 'Сайт', amount: 300 });
    await insert({ source: 'Звонок', amount: 3000, [probabilityKey]: 50 });
    const duplicate = await insert({ source: 'Сайт', amount: 4000, [probabilityKey]: 100 });
    await pool.query("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1, $2, 'duplicate')", [duplicate, original]);

    // Не используем пресет «Активные» — он сам исключил бы дубль до расчёта.
    const items = [{ field: 'id', op: 'in', value: ids }, { field: 'statusKey', op: 'eq', value: stage.key }];
    const all = await getFunnel('deal', viewer, { search: { filter: { logic: 'AND', items } } });
    expect(all?.total).toEqual({ count: 3, sum: 4500 });
    expect(all?.byStatus.find((s) => s.statusKey === stage.key)?.forecast).toBe(1806);

    const filter = { logic: 'AND', items: [...items, { field: 'data.source', op: 'eq', value: 'Сайт' }] };
    const filtered = await getFunnel('deal', viewer, { search: { filter } });
    expect(filtered?.total).toEqual({ count: 2, sum: 1500 });
    expect(filtered?.pipelineSum).toBe(1500);
    expect(filtered?.byStatus.find((s) => s.statusKey === stage.key)).toMatchObject({
      active: true, count: 2, sum: 1500, forecast: 306, withoutProbability: 1,
    });
    expect(filtered?.bySource).toEqual([{ source: 'Сайт', count: 2, sum: 1500 }]);
    expect(filtered?.byOwner).toMatchObject([{ count: 2, sum: 1500 }]);
  } finally {
    // Внешние ключи record_links удаляют связь вместе с тестовыми записями.
    await pool.query(
      'DELETE FROM records WHERE account_id = $1 AND object_type_id = $2 AND title = $3 AND id = ANY($4::bigint[])',
      [acc, deal.id, title, ids],
    );
  }
}, 60_000);
