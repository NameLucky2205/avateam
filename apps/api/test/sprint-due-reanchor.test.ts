import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, tx } from '../src/db.js';
import { accountId, accountTimezone } from '../src/metamodel.js';
import { createRecord } from '../src/records.js';
import { createBoard, createCardInColumn, moveRecord, type Board } from '../src/dev/boards.js';
import { sprintEndInstant } from '../src/dev/sprint-due.js';
import { reanchorSprintDues } from '../src/dev/sprint-due-reanchor.js';
import { testActorId } from './task-fixture.js';

/**
 * Смена пояса организации пересчитывает сроки «из спринта» (жучок №214).
 *
 * На боевом пояс организации остался Etc/UTC, и срок из спринта 01–31.10.2026
 * встал на 31.10 23:59 UTC — по Якутску 01.11 08:59. Когда владелец выставит
 * пояс, такие сроки должны переехать на конец спринта в новом поясе (то же —
 * миграция 0196). Сроки, поставленные человеком, не трогаем; повтор — пустой.
 */
const SLOW = { timeout: 60000 };
const MARK = `REANCHOR-${Date.now()}`;
let actorId: number;
let acc: number;
let fromTz: string;
let toTz: string;
let board: Board;

const backlog = (b: Board): number => (b.columns.find((c) => c.stage === 'backlog') ?? b.columns[0]!).id;

async function dueOf(recordId: number): Promise<string | null> {
  const row = (await pool.query('SELECT due_at FROM records WHERE id = $1', [recordId])).rows[0];
  return row?.due_at ? new Date(row.due_at).toISOString() : null;
}

beforeAll(async () => {
  actorId = await testActorId();
  acc = await accountId();
  fromTz = await accountTimezone();
  // Любой пояс, отличный от текущего пояса тестовой организации.
  toTz = fromTz === 'Asia/Yakutsk' ? 'Europe/Moscow' : 'Asia/Yakutsk';
  board = await createBoard({ name: `${MARK}-sprint`, kind: 'sprint', startsOn: '2030-05-01', endsOn: '2030-05-31' }, actorId);
});

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('пересчёт сроков из спринта при смене пояса организации', () => {
  it('срок из спринта переезжает, ручной — нет; повтор ничего не меняет', SLOW, async () => {
    const oldEnd = sprintEndInstant('2030-05-31', fromTz)!.toISOString();
    const newEnd = sprintEndInstant('2030-05-31', toTz)!.toISOString();

    // Срок поставил спринт: карточка создана в колонке без даты.
    const { recordId: fromSprint } = await createCardInColumn(
      { columnId: backlog(board), title: `${MARK}-sprint` }, actorId,
    );
    expect(await dueOf(fromSprint)).toBe(oldEnd);

    // Тот же срок поставил человек: спринт его не менял, пометки «из спринта» нет.
    const manual = (await createRecord({
      objectTypeKey: 'task', title: `${MARK}-manual`, data: {}, assigneeIds: [actorId], dueAt: oldEnd,
    }, actorId)) as { id: number };
    await moveRecord(manual.id, backlog(board), actorId);
    expect(await dueOf(manual.id)).toBe(oldEnd);

    const moved = await tx((c) => reanchorSprintDues(c, { accountId: acc, fromTz, toTz, actorId }));

    expect(moved.map((m) => m.recordId)).toContain(fromSprint);
    expect(moved.map((m) => m.recordId)).not.toContain(manual.id);
    expect(await dueOf(fromSprint)).toBe(newEnd);
    expect(await dueOf(manual.id)).toBe(oldEnd);

    // В ленте — правка срока с пометкой «из спринта»: её узнает следующий пересчёт.
    const last = (await pool.query(
      `SELECT payload FROM record_actions WHERE record_id = $1 AND type = 'field_change' ORDER BY id DESC LIMIT 1`,
      [fromSprint]
    )).rows[0] as { payload: { changes: Array<Record<string, unknown>> } };
    expect(last.payload.changes[0]).toMatchObject({ key: 'dueAt', source: 'sprint', old: oldEnd, new: newEnd });

    const again = await tx((c) => reanchorSprintDues(c, { accountId: acc, fromTz, toTz, actorId }));
    expect(again.map((m) => m.recordId)).not.toContain(fromSprint);

    // И обратно — пересчитанный срок снова узнаётся как поставленный спринтом.
    const back = await tx((c) => reanchorSprintDues(c, { accountId: acc, fromTz: toTz, toTz: fromTz, actorId }));
    expect(back.map((m) => m.recordId)).toContain(fromSprint);
    expect(await dueOf(fromSprint)).toBe(oldEnd);
  });

  it('завершённую задачу не трогаем', SLOW, async () => {
    const oldEnd = sprintEndInstant('2030-05-31', fromTz)!.toISOString();
    const { recordId } = await createCardInColumn({ columnId: backlog(board), title: `${MARK}-closed` }, actorId);
    await pool.query(
      `UPDATE records SET status_id = (SELECT s.id FROM statuses s JOIN object_types ot ON ot.status_set_id = s.status_set_id
         WHERE ot.id = records.object_type_id AND s.active = FALSE ORDER BY s.id LIMIT 1) WHERE id = $1`,
      [recordId]
    );

    const moved = await tx((c) => reanchorSprintDues(c, { accountId: acc, fromTz, toTz, actorId }));

    expect(moved.map((m) => m.recordId)).not.toContain(recordId);
    expect(await dueOf(recordId)).toBe(oldEnd);
  });

  it('#737: срок от дополнительной доски пересчитывается при совпадении дат окончания с основной доской', SLOW, async () => {
    const boardA = await createBoard(
      { name: `${MARK}-primary-A`, kind: 'sprint', startsOn: '2030-07-01', endsOn: '2030-08-31' }, actorId,
    );
    const boardB = await createBoard(
      { name: `${MARK}-extra-B`, kind: 'sprint', startsOn: '2030-07-01', endsOn: '2030-07-31' }, actorId,
    );

    const oldEnd = sprintEndInstant('2030-07-31', fromTz)!.toISOString();
    const newEnd = sprintEndInstant('2030-07-31', toTz)!.toISOString();

    // 1. Помещаем задачу на основную доску A (срок 2030-08-31).
    const { recordId } = await createCardInColumn(
      { columnId: backlog(boardA), title: `${MARK}-multi-board` }, actorId,
    );
    // 2. Добавляем ту же задачу на дополнительную доску B с более ранним окончанием (2030-07-31) →
    //    срок перезаписывается с source='sprint', boardId=boardB.id.
    await moveRecord(recordId, backlog(boardB), actorId);
    expect(await dueOf(recordId)).toBe(oldEnd);

    // 3. Меняем дату окончания основной доски A так, чтобы она совпала с B (2030-07-31).
    await pool.query('UPDATE boards SET ends_on = $1 WHERE id = $2', ['2030-07-31', boardA.id]);

    // 4. Смена часового пояса должна найти совпадение по boardId=B и пересчитать срок.
    const moved = await tx((c) => reanchorSprintDues(c, { accountId: acc, fromTz, toTz, actorId }));
    const entry = moved.find((m) => m.recordId === recordId);
    expect(entry).toMatchObject({ recordId, boardId: boardB.id, oldDue: oldEnd, newDue: newEnd });
    expect(await dueOf(recordId)).toBe(newEnd);
  });
});
