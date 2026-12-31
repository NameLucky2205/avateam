import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { exportRecordsCsv, importRecordsCsv, parseCsv } from '../src/import-export.js';
import type { Viewer } from '../src/records.js';
import { assertFieldsViewable, hiddenFieldKeys } from '../src/permissions.js';
import { testActorId } from './task-fixture.js';

/**
 * Выгрузка списка в CSV (жучок №160): заголовки — названия, разделитель «;»,
 * только строки экрана в его порядке; файл читается импортом обратно.
 */
const SLOW = { timeout: 60000 };
const STAMP = Date.now();
const MARK = `CSVEXP-${STAMP}`;

let viewer: Viewer;
let accountId: number;
let typeId: number;
let typeKey: string;
let setId: number;
const ids: number[] = [];

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  accountId = Number((await pool.query('SELECT account_id FROM users WHERE id = $1', [viewer.userId])).rows[0].account_id);
  setId = (await pool.query(`INSERT INTO status_sets (account_id, name) VALUES ($1, $2) RETURNING id`, [accountId, `${MARK}-набор`])).rows[0].id;
  const statusId = (await pool.query(
    `INSERT INTO statuses (status_set_id, key, name, active, position, is_initial) VALUES ($1, 'new', 'Новая', true, 1, true) RETURNING id`, [setId])).rows[0].id;
  typeKey = `csvexp_${STAMP}`;
  typeId = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1, $2, $3, 'project', $4) RETURNING id`,
    [accountId, typeKey, `${MARK}-тип`, setId])).rows[0].id;
  await pool.query(
    `INSERT INTO fields (account_id, object_type_id, key, name, type, options, position) VALUES ($1, $2, 'amount', 'Сумма сделки', 'money', '{}'::jsonb, 1),
       ($1, $2, 'closed_result', 'Сделка завершена', 'list', '{"hidden":true,"retired":true}'::jsonb, 2)`,
    [accountId, typeId]);
  for (const [title, amount] of [['Первая', 1500.5], ['Вторая', 200], ['Третья', 3]] as const) {
    ids.push(Number((await pool.query(
      `INSERT INTO records (account_id, object_type_id, status_id, title, data) VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
      [accountId, typeId, statusId, `${MARK} ${title}`, JSON.stringify({ amount })])).rows[0].id));
  }
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM fields WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM object_types WHERE id = $1', [typeId]);
  await pool.query('DELETE FROM status_sets WHERE id = $1', [setId]);
}, SLOW.timeout);

describe('выгрузка списка в CSV', () => {
  it('заголовки для человека, разделитель «;», дробь через запятую', async () => {
    const { csv } = await exportRecordsCsv(typeKey, viewer);
    const [header, ...rows] = parseCsv(csv);
    expect(header).toEqual(['№', 'Название', 'Статус', 'Контрагент', 'Проект', 'Исполнители', 'Сумма сделки', 'Создана', 'Срок']);
    expect(rows.find((r) => r[1] === `${MARK} Первая`)?.slice(2, 3)).toEqual(['Новая']);
    expect(rows.find((r) => r[1] === `${MARK} Первая`)?.[6]).toBe('1500,5');
    expect(rows.find((r) => r[1] === `${MARK} Первая`)?.[7]).toMatch(/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);
  }, SLOW.timeout);

  it('не позволяет отбирать данные по архивному результату, в том числе в отчёте по всем типам', async () => {
    for (const key of [typeId, typeKey, null]) {
      await expect(assertFieldsViewable(key, viewer.role, ['closed_result'])).rejects.toMatchObject({ status: 403 });
    }
    const hidden = await hiddenFieldKeys(typeId, viewer.role, ['amount', 'closed_result']);
    expect([...hidden]).toEqual(['closed_result']);
    await expect(assertFieldsViewable(typeKey, viewer.role, ['amount'])).resolves.toBeUndefined();
  }, SLOW.timeout);

  it('пропускает старый результат сделки по ключу и заголовку при проверке импорта', async () => {
    const input = 'Название;closed_result;Сделка завершена;Сумма сделки\nПример;Да;Успешно;1500';
    const result = await importRecordsCsv(typeKey, input, viewer.userId, true);
    expect(result.columns.fields).toEqual(['amount']);
    expect(result.columns.ignored).toEqual(['closed_result', 'Сделка завершена']);
  }, SLOW.timeout);

  it('только строки экрана и в его порядке', async () => {
    const out = await exportRecordsCsv(typeKey, viewer, { ids: [ids[2]!, ids[0]!] });
    expect(out).toMatchObject({ rows: 2, truncated: false });
    expect(parseCsv(out.csv).slice(1).map((r) => r[1])).toEqual([`${MARK} Третья`, `${MARK} Первая`]);
    expect((await exportRecordsCsv(typeKey, viewer, { ids: [ids[1]!, 999_999_999] }))).toMatchObject({ rows: 1, truncated: true });
  }, SLOW.timeout);

  it('импорт читает выгрузку обратно (проверка без записи)', async () => {
    const { csv } = await exportRecordsCsv(typeKey, viewer, { ids: [ids[0]!] });
    const result = await importRecordsCsv(typeKey, `﻿${csv}`, viewer.userId, true);
    expect(result).toMatchObject({ total: 1, created: 1, failed: 0 });
    expect(result.columns).toMatchObject({ title: true, status: true, assignees: true, dueAt: true, fields: ['amount'] });
    expect(result.columns.ignored).toEqual(['Контрагент', 'Проект']);
  }, SLOW.timeout);

  // GitLab #97: «Проверить» обещал 4 годные строки, «Импортировать» создавал 3 —
  // предпросмотр проверял только название.
  it('«Проверить» отказывает там же и тем же текстом, что импорт', async () => {
    const csv = [
      'Название;Сумма сделки',
      `${MARK} годная;1 234,50`,
      ';10',
      `${MARK} буквы;abc`,
      `${MARK} экспонента;1e3`,
    ].join('\n');
    const dry = await importRecordsCsv(typeKey, csv, viewer.userId, true);
    expect(dry).toMatchObject({ total: 4, created: 1, failed: 3 });
    expect(dry.results.filter((r) => !r.ok).map((r) => r.row)).toEqual([3, 4, 5]);
    expect(dry.results.find((r) => r.row === 4)?.error).toMatch(/Сумма сделки» должно быть числом/);

    const real = await importRecordsCsv(typeKey, csv, viewer.userId, false);
    expect(real).toMatchObject({ total: 4, created: 1, failed: 3 });
    expect(real.results.map((r) => [r.row, r.ok, r.error])).toEqual(dry.results.map((r) => [r.row, r.ok, r.error]));
    const createdId = real.results.find((r) => r.ok)?.id;
    expect(createdId).toBeTypeOf('number');
    const stored = (await pool.query('SELECT data FROM records WHERE id = $1', [createdId])).rows[0].data;
    expect(stored.amount).toBe(1234.5);
  }, SLOW.timeout);
});

