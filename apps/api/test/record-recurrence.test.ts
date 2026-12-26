import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createRecord, setStatus } from '../src/records.js';
import { applyMigrationFrom, hasMigration } from './migration-fixture.js';
import { testActorId } from './task-fixture.js';

/**
 * Повторяющаяся задача: QA 19.10.2026, GitLab #81, #82, #118.
 *
 * #81 — копия теряла проект, контрагента и родителя;
 * #82 — закрыли, вернули в работу, закрыли снова — вторая копия на тот же период;
 * #118 — срок копии = старый срок + шаг: копия просроченной задачи сразу красная.
 */
const SLOW = { timeout: 60000 };
const MARK = `RECUR-${Date.now()}`;
const DAY_MS = 86_400_000;
let actorId: number;
let projectId: number;
let counterpartyId: number;
let parentId: number;

async function create(input: Record<string, unknown>): Promise<number> {
  const rec = await createRecord(input as Parameters<typeof createRecord>[0], actorId) as { id: number };
  return Number(rec.id);
}

interface CopyRow {
  id: number; project_id: number | null; counterparty_id: number | null; parent_id: number | null;
  due_at: Date; data: Record<string, unknown>; status_key: string;
}

async function copiesOf(sourceId: number): Promise<CopyRow[]> {
  return (await pool.query(
    `SELECT r.id, r.project_id, r.counterparty_id, r.parent_id, r.due_at, r.data, s.key AS status_key
       FROM records r LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.recurred_from_id = $1 AND r.deleted_at IS NULL ORDER BY r.id`,
    [sourceId],
  )).rows as CopyRow[];
}

async function recurringTask(title: string, dueAt: string, data: Record<string, unknown> = {}): Promise<number> {
  return create({
    objectTypeKey: 'task', title: `${MARK} ${title}`, assigneeIds: [actorId], dueAt,
    projectId, counterpartyId, parentId,
    data: { recurrence: { freq: 'daily', interval: 1 }, ...data },
  });
}

beforeAll(async () => {
  actorId = await testActorId();
  projectId = await create({ objectTypeKey: 'project', title: `${MARK} проект`, data: {} });
  counterpartyId = await create({ objectTypeKey: 'counterparty', title: `${MARK} ООО «Повтор»`, data: {} });
  parentId = await create({
    objectTypeKey: 'task', title: `${MARK} родитель`, assigneeIds: [actorId],
    dueAt: '2030-01-01T12:00:00.000Z', data: {},
  });
}, SLOW.timeout);

afterAll(async () => {
  await pool.query(`UPDATE records SET recurred_from_id = NULL, parent_id = NULL WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
}, SLOW.timeout);

describe('повторяющаяся задача', () => {
  it('копия в том же проекте, у того же контрагента и родителя, с чек-листом без отметок (#81)', async () => {
    const src = await recurringTask('связи', new Date(Date.now() + 2 * DAY_MS).toISOString(), {
      checklist: [{ text: 'шаг', done: true }], _planfixId: 999,
    });
    await setStatus(src, 'done', actorId);
    const [copy] = await copiesOf(src);
    expect(copy).toMatchObject({ project_id: projectId, counterparty_id: counterpartyId, parent_id: parentId, status_key: 'new' });
    expect(copy?.data.checklist).toEqual([{ text: 'шаг', done: false }]);
    expect(copy?.data).not.toHaveProperty('_planfixId');
    expect(copy?.data.recurrence).toEqual({ freq: 'daily', interval: 1 });
    const trail = (await pool.query(
      `SELECT record_id FROM record_actions WHERE payload->>'kind' IN ('recurrence','child')
         AND (payload->>'nextId' = $1 OR payload->>'childId' = $1)`, [String(copy?.id)],
    )).rows.map((r) => Number(r.record_id));
    expect(trail.sort()).toEqual([src, parentId].sort());
  }, SLOW.timeout);

  it('закрыли, вернули в работу, закрыли снова — копия одна (#82)', async () => {
    const src = await recurringTask('повторное закрытие', new Date(Date.now() + DAY_MS).toISOString());
    await setStatus(src, 'done', actorId);
    await setStatus(src, 'in_progress', actorId);
    await setStatus(src, 'done', actorId);
    expect(await copiesOf(src)).toHaveLength(1);
  }, SLOW.timeout);

  it('копия в Корзине не мешает: следующее закрытие создаёт новую', async () => {
    const src = await recurringTask('копия удалена', new Date(Date.now() + DAY_MS).toISOString());
    await setStatus(src, 'done', actorId);
    const [first] = await copiesOf(src);
    await pool.query('UPDATE records SET deleted_at = now() WHERE id = $1', [first?.id]);
    await setStatus(src, 'in_progress', actorId);
    await setStatus(src, 'done', actorId);
    const copies = await copiesOf(src);
    expect(copies).toHaveLength(1);
    expect(copies[0]?.id).not.toBe(first?.id);
  }, SLOW.timeout);

  it('копия просроченной задачи — на будущий период, не просрочена (#118)', async () => {
    const src = await recurringTask('просрочена', new Date(Date.now() - 4 * DAY_MS).toISOString());
    await setStatus(src, 'done', actorId);
    const [copy] = await copiesOf(src);
    expect(new Date(copy!.due_at).getTime()).toBeGreaterThan(Date.now());
  }, SLOW.timeout);
});

/**
 * Миграция 0200: копии, созданные до неё, связываются с исходной по событию
 * record.created — иначе первое закрытие после выкладки снова дало бы дубль.
 */
describe.runIf(hasMigration('0200_records_recurred_from.sql'))('миграция 0200: связь копии с исходной', () => {
  it('заполняет recurred_from_id по событию и повтор безопасен', async () => {
    const src = await create({
      objectTypeKey: 'task', title: `${MARK} старая исходная`, assigneeIds: [actorId],
      dueAt: '2030-01-01T12:00:00.000Z', data: {},
    });
    const copy = await create({
      objectTypeKey: 'task', title: `${MARK} старая копия`, assigneeIds: [actorId],
      dueAt: '2030-01-02T12:00:00.000Z', data: {},
    });
    const acc = (await pool.query('SELECT account_id FROM records WHERE id = $1', [copy])).rows[0].account_id;
    await pool.query(
      `INSERT INTO domain_events (account_id, aggregate_type, aggregate_id, type, payload, actor_id)
       VALUES ($1, 'record', $2, 'record.created', $3::jsonb, $4)`,
      [acc, copy, JSON.stringify({ recordId: copy, recurredFrom: src }), actorId],
    );
    // Ремонт данных миграции — дважды: заполняет и повтор безопасен. DDL уже
    // накатил migrate.mjs, а роли тестов он запрещён (migration-fixture.ts).
    await applyMigrationFrom('0200_records_recurred_from.sql', 'UPDATE records r');
    await applyMigrationFrom('0200_records_recurred_from.sql', 'UPDATE records r');
    const row = (await pool.query('SELECT recurred_from_id FROM records WHERE id = $1', [copy])).rows[0];
    expect(Number(row.recurred_from_id)).toBe(src);
  }, SLOW.timeout);
});
