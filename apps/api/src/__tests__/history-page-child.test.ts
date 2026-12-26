// Жучок №180: правка описания и создание подзадачи не попадали в «Историю».
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { createRecord, recordHistory } from '../records.js';
import { saveRecordPage } from '../record-page/model.js';

const MARK = `HISTPAGE${Date.now()}`;
// Родитель и подзадача должны получить один и тот же момент независимо от длительности INSERT.
const DUE_AT = new Date(Date.now() + 86_400_000).toISOString();
const SLOW = { timeout: 60000 };
const records: number[] = [];
let user = 0;

beforeAll(async () => {
  user = (await pool.query(
    `INSERT INTO users (account_id, login, name) VALUES ($1,$2,'Виктор') RETURNING id`, [await accountId(), `${MARK}u`]
  )).rows[0].id;
}, 60000);

afterAll(async () => {
  if (records.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  // createRecord пишет record.created от имени тестового человека.
  if (user) await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = $1', [user]);
  if (user) await pool.query('DELETE FROM users WHERE id=$1', [user]);
  await pool.end();
}, 60000);

const viewer = () => ({ userId: user, role: 'owner' as const, isStaff: true });

async function newTask(title: string, parentId?: number): Promise<number> {
  const rec = await createRecord({
    objectTypeKey: 'task', title, data: {}, assigneeIds: [user],
    dueAt: DUE_AT, ...(parentId ? { parentId } : {}),
  }, user);
  records.push(rec.id);
  return rec.id;
}

describe('история задачи', () => {
  it('правка описания — одна строка на сеанс, повторное сохранение без изменений не пишется', SLOW, async () => {
    const id = await newTask(`${MARK} описание`);
    await saveRecordPage(id, '<p>Первый текст</p>', user);
    await saveRecordPage(id, '<p>Первый текст, дописанный</p>', user);
    await saveRecordPage(id, '<p>Первый текст, дописанный</p>', user);
    const page = (await recordHistory(id, viewer())).filter((e) => e.kind === 'page');
    expect(page).toHaveLength(1);
    expect(page[0]?.text).toBe('написал описание');
  });

  it('созданная подзадача видна в истории родителя', SLOW, async () => {
    const parent = await newTask(`${MARK} родитель`);
    const child = await newTask(`${MARK} подзадача`, parent);
    const rows = (await recordHistory(parent, viewer())).filter((e) => e.kind === 'child');
    expect(rows.map((e) => e.text)).toEqual([`добавил подзадачу #${child} «${MARK} подзадача»`]);
  });
});
