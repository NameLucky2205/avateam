import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountTimezone } from '../src/metamodel.js';
import { createRecord } from '../src/records.js';
import { closeBoard, createBoard, createCardInColumn, moveRecord, type Board } from '../src/dev/boards.js';
import { localDay, sprintEndInstant } from '../src/dev/sprint-due.js';
import { testActorId } from './task-fixture.js';

/**
 * Срок задачи из спринта на живой базе (№60681, решение владельца 16.10.2026).
 *
 * Задача, поставленная на доску с датой окончания, получает срок = конец
 * спринта, если он пуст или позже; ранний срок не трогается; изменение
 * пишется в ленту как правка поля «Срок» с пометкой «взят из спринта».
 * При закрытии спринта незавершённая задача со сроком, равным концу старого,
 * получает конец нового.
 */

const SLOW = { timeout: 60000 };
const MARK = `SPRINTDUE-${Date.now()}`;
const DAY = 86_400_000;

let actorId: number;
let tz: string;
let sprint: Board;
let nextSprint: Board;

const dayFromNow = (days: number): string => localDay(new Date(Date.now() + days * DAY), tz);
const endOf = (b: Board): string => sprintEndInstant(b.endsOn!, tz)!.toISOString();
const firstColumn = (b: Board, stage = 'backlog'): number =>
  (b.columns.find((c) => c.stage === stage) ?? b.columns[0]!).id;

async function dueOf(recordId: number): Promise<string | null> {
  const row = (await pool.query('SELECT due_at FROM records WHERE id = $1', [recordId])).rows[0];
  return row?.due_at ? new Date(row.due_at).toISOString() : null;
}

async function dueChanges(recordId: number): Promise<Array<Record<string, unknown>>> {
  const rows = (await pool.query(
    `SELECT payload FROM record_actions WHERE record_id = $1 AND type = 'field_change' ORDER BY id`,
    [recordId]
  )).rows as Array<{ payload: { changes: Array<Record<string, unknown>> } }>;
  return rows.flatMap((r) => r.payload.changes).filter((c) => c.key === 'dueAt');
}

async function task(title: string, dueAt: string): Promise<number> {
  const rec = (await createRecord(
    { objectTypeKey: 'task', title: `${MARK}-${title}`, assigneeIds: [actorId], dueAt },
    actorId
  )) as { id: number };
  return rec.id;
}

beforeAll(async () => {
  actorId = await testActorId();
  tz = await accountTimezone();
  sprint = await createBoard(
    { name: `${MARK}-sprint`, kind: 'sprint', startsOn: dayFromNow(0), endsOn: dayFromNow(10) }, actorId
  );
  nextSprint = await createBoard(
    { name: `${MARK}-next`, kind: 'sprint', startsOn: dayFromNow(11), endsOn: dayFromNow(24) }, actorId
  );
}, SLOW.timeout);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
}, SLOW.timeout);

describe('срок задачи из спринта', () => {
  it('границы спринта совпадают с введёнными календарными днями, включая стык годов', async () => {
    const dates = { startsOn: '2026-12-31', endsOn: '2027-01-02' };
    const board = await createBoard({ name: `${MARK}-dates`, kind: 'sprint', ...dates }, actorId);
    expect(board).toMatchObject(dates);
  }, SLOW.timeout);

  it('задача «Разработки» без срока, заведённая в колонке, получает конец спринта и запись в ленте', async () => {
    const { recordId } = await createCardInColumn({ columnId: firstColumn(sprint), title: `${MARK}-dev` }, actorId);
    expect(await dueOf(recordId)).toBe(endOf(sprint));
    const [change] = await dueChanges(recordId);
    expect(change).toMatchObject({ label: 'Срок', old: null, new: endOf(sprint), source: 'sprint' });
    expect(String(change!.note)).toContain(`${MARK}-sprint`);
  }, SLOW.timeout);

  it('срок позже конца спринта при постановке на доску становится концом спринта', async () => {
    const id = await task('late', new Date(Date.now() + 60 * DAY).toISOString());
    await moveRecord(id, firstColumn(sprint), actorId);
    expect(await dueOf(id)).toBe(endOf(sprint));
  }, SLOW.timeout);

  it('срок раньше конца спринта не трогается, и в ленте нет правки срока', async () => {
    const early = new Date(Date.now() + 3 * DAY).toISOString();
    const id = await task('early', early);
    await moveRecord(id, firstColumn(sprint), actorId);
    expect(await dueOf(id)).toBe(early);
    expect(await dueChanges(id)).toHaveLength(0);
  }, SLOW.timeout);

  it('перетаскивание по колонкам той же доски срок не откатывает', async () => {
    const id = await task('drag', new Date(Date.now() + 60 * DAY).toISOString());
    await moveRecord(id, firstColumn(sprint), actorId);
    const extended = new Date(Date.now() + 40 * DAY).toISOString();
    await pool.query('UPDATE records SET due_at = $2 WHERE id = $1', [id, extended]);
    await moveRecord(id, firstColumn(sprint, 'active'), actorId);
    expect(await dueOf(id)).toBe(extended);
  }, SLOW.timeout);

  it('при закрытии спринта незавершённая задача со сроком спринта переезжает на конец следующего', async () => {
    const own = new Date(Date.now() + 20 * DAY).toISOString();
    const auto = (await createCardInColumn({ columnId: firstColumn(sprint), title: `${MARK}-carry-auto` }, actorId)).recordId;
    const mine = await task('carry-own', own);
    await moveRecord(mine, firstColumn(sprint), actorId);
    // Свой срок позже конца спринта при постановке урезан — вернём его, как будто продлили руками.
    await pool.query('UPDATE records SET due_at = $2 WHERE id = $1', [mine, own]);

    await closeBoard(sprint.id, actorId, nextSprint.id);

    expect(await dueOf(auto)).toBe(endOf(nextSprint));
    expect(await dueOf(mine)).toBe(own);
  }, SLOW.timeout);
});
