import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { getRecord, listRecordActionsBefore, type Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * Пустые комментарии из Planfix в ленте (жучок №136).
 *
 * Было: у сделки #50725 в ленте стоял комментарий «ПланФикс 20.01.2026, 23:55»
 * без единого слова — перенос записал реплику, от которой после очистки
 * разметки остались одни пробелы. Стало: такой перенесённый комментарий лента
 * не показывает и не считает; свой пустой комментарий (например, с файлом)
 * остаётся на месте.
 */
const SLOW = { timeout: 60000 };
const STAMP = Date.now();
const MARK = `PFEMPTY-${STAMP}`;

let viewer: Viewer;
let accountId: number;
let typeId: number;
let setId: number;
let recordId: number;
const ids: Record<'empty' | 'blank' | 'text' | 'own', number> = { empty: 0, blank: 0, text: 0, own: 0 };

async function comment(text: string, payload: Record<string, unknown>): Promise<number> {
  return Number((await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'comment', $3, $4::jsonb) RETURNING id`,
    [recordId, viewer.userId, text, JSON.stringify(payload)])).rows[0].id);
}

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  accountId = Number((await pool.query('SELECT account_id FROM users WHERE id = $1', [viewer.userId])).rows[0].account_id);
  setId = (await pool.query(`INSERT INTO status_sets (account_id, name) VALUES ($1, $2) RETURNING id`, [accountId, `${MARK}-набор`])).rows[0].id;
  await pool.query(`INSERT INTO statuses (status_set_id, key, name, active, position) VALUES ($1, 'new', 'Новая', true, 1)`, [setId]);
  typeId = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1, $2, $3, 'project', $4) RETURNING id`,
    [accountId, `pfempty_${STAMP}`, `${MARK}-тип`, setId])).rows[0].id;
  const statusId = (await pool.query('SELECT id FROM statuses WHERE status_set_id = $1 LIMIT 1', [setId])).rows[0].id;
  recordId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, status_id, title, data) VALUES ($1, $2, $3, $4, '{"_planfix": true}'::jsonb) RETURNING id`,
    [accountId, typeId, statusId, `${MARK} сделка`])).rows[0].id);
  ids.empty = await comment('', { _planfix: true, author: 'ПланФикс' });
  ids.blank = await comment(` ${String.fromCharCode(0xa0)}\n`, { _planfix: true, author: 'ПланФикс' });
  ids.text = await comment('Переговорил с Ильёй', { _planfix: true, author: 'Иван Соколов' });
  ids.own = await comment('', {});
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM record_actions WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
  await pool.query('DELETE FROM object_types WHERE id = $1', [typeId]);
  await pool.query('DELETE FROM status_sets WHERE id = $1', [setId]);
}, SLOW.timeout);

describe('лента записи и пустые комментарии из Planfix', () => {
  it('карточка не показывает и не считает перенесённый комментарий без текста', async () => {
    const record = await getRecord(recordId, viewer);
    const shown = (record.actions as Array<{ id: number }>).map((a) => Number(a.id));
    expect(shown).toEqual([ids.text, ids.own]);
    expect(record.actionsMeta).toMatchObject({ total: 2, loaded: 2, hasMore: false });
  }, SLOW.timeout);

  it('догрузка ранних действий отсекает их так же', async () => {
    const page = await listRecordActionsBefore(recordId, ids.own + 1, 60, viewer);
    expect(page.actions.map((a) => Number(a.id))).toEqual([ids.text, ids.own]);
    expect(page.hasMore).toBe(false);
  }, SLOW.timeout);
});
