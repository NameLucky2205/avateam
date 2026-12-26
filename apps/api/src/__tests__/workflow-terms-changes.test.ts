// GitLab #125: окно «Условия и исполнение» шлёт все поля разом, и каждое
// сохранение писало «Изменены условия: этап, …, дата исполнения», а смена
// одного этапа поднимала ревизию условий — сформированный документ начинал
// считаться устаревшим. Проверяем на живой базе, что в ленту и в ревизию
// попадает только настоящее изменение.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { getTerms, patchCase } from '../document-workflows/model.js';
import type { Viewer } from '../records.js';

const MARK = `TERMSDIFF${Date.now()}`;
const SLOW = { timeout: 60000 };
const records: number[] = [];
let admin = 0;
let viewer: Viewer;

async function contract(): Promise<number> {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, data, status_id)
     SELECT $1, ot.id, $2, $3, '{"amount": 12000}'::jsonb,
            (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'creating')
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'contract'
     RETURNING id`,
    [acc, `${MARK} договор`, admin]
  )).rows[0] as { id: number };
  records.push(row.id);
  return row.id;
}

/** Ровно то, что шлёт окно, когда человек ничего не правил. */
async function unchanged(id: number) {
  const t = await getTerms(id);
  return { revision: t.revision, amount: t.amount, currency: t.currency, contactId: t.contactId, notes: t.notes,
    paymentTerms: t.paymentTerms, plannedDueAt: t.plannedDueAt, actualCompletedAt: t.actualCompletedAt };
}

async function termActions(id: number): Promise<Array<{ changed: string[] }>> {
  return (await pool.query(
    `SELECT payload->'changed' AS changed FROM record_actions
      WHERE record_id = $1 AND type = 'system' AND payload->>'kind' = 'document_workflow_updated' ORDER BY id`, [id]
  )).rows as Array<{ changed: string[] }>;
}

beforeAll(async () => {
  const acc = await accountId();
  admin = (await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Админ','admin') RETURNING id`, [acc, `${MARK}admin`]
  )).rows[0].id;
  viewer = { userId: admin, role: 'admin', isStaff: true };
}, 60000);

afterAll(async () => {
  if (records.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = $1', [admin]);
  await pool.query('DELETE FROM users WHERE id = $1', [admin]);
  await pool.end();
}, 60000);

describe('лента и ревизия условий дела', () => {
  it('сохранение без правок не меняет ни ревизию, ни ленту', SLOW, async () => {
    const id = await contract();
    const before = await unchanged(id);
    await patchCase(id, viewer, before);
    expect((await getTerms(id)).revision).toBe(before.revision);
    expect(await termActions(id)).toEqual([]);
  });

  it('правка одних «Условий оплаты» — одна запись только про них', SLOW, async () => {
    const id = await contract();
    const before = await unchanged(id);
    await patchCase(id, viewer, { ...before, paymentTerms: 'предоплата 100 %' });
    expect((await getTerms(id)).revision).toBe(before.revision + 1);
    expect(await termActions(id)).toEqual([{ changed: ['paymentTerms'] }]);
  });

  it('смена этапа — без «Изменены условия» и без новой ревизии', SLOW, async () => {
    const id = await contract();
    const before = await unchanged(id);
    await patchCase(id, viewer, { ...before, stage: 'signing', stageComment: 'отправили клиенту' });
    expect((await getTerms(id)).revision).toBe(before.revision);
    expect(await termActions(id)).toEqual([]);
    const status = (await pool.query(
      'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1', [id]
    )).rows[0] as { key: string };
    expect(status.key).toBe('signing');
  });
});
