import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { updateRecord } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Смена постановщика задачи.
 *
 * Поля authorId в PATCH не было вовсе: переданную задачу правили в базе руками,
 * а карточка показывала прежнего автора как факт. Право отдаём администратору и
 * самому постановщику — исполнителю оно не нужно: он ведёт работу, а не решает,
 * с кого задача началась.
 */
const MARK = `AUTHOR-${Date.now()}`;

interface TaskRow { id: number; authorId: number | null }

/** Сотрудник, который не является владельцем аккаунта, — «другой постановщик». */
async function otherStaffId(ownerId: number): Promise<number | null> {
  const row = (await pool.query<{ id: number }>(
    `SELECT id FROM users WHERE id <> $1 AND kind = 'staff' ORDER BY id LIMIT 1`,
    [ownerId]
  )).rows[0];
  return row ? Number(row.id) : null;
}

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
});

describe('постановщик задачи', () => {
  it('меняется через PATCH и виден в карточке', async () => {
    const owner = await testActorId();
    const other = await otherStaffId(owner);
    if (other == null) return; // в сиде один сотрудник — передавать некому

    const task = (await createTestTask(`${MARK}-передача`)) as TaskRow;
    const updated = (await updateRecord(task.id, { authorId: other }, owner)) as TaskRow;

    expect(updated.authorId).toBe(other);
  });

  it('несуществующий сотрудник — отказ 400, а не пятисотка внешнего ключа', async () => {
    const owner = await testActorId();
    const task = (await createTestTask(`${MARK}-неизвестный`)) as TaskRow;

    await expect(updateRecord(task.id, { authorId: 999999999 }, owner))
      .rejects.toMatchObject({ status: 400 });
  });

  it('посторонний сменить постановщика не может', async () => {
    const owner = await testActorId();
    const other = await otherStaffId(owner);
    if (other == null) return;

    // Задача принадлежит владельцу; актор — другой сотрудник, не администратор.
    const task = (await createTestTask(`${MARK}-чужая`)) as TaskRow;
    const role = (await pool.query<{ role: string }>(
      'SELECT role FROM users WHERE id=$1', [other]
    )).rows[0]?.role;
    if (role === 'owner' || role === 'admin') return; // администратору это можно

    // Чужую задачу, которую сотрудник не видит, правка не раскрывает: 404, а не 403.
    const error = await updateRecord(task.id, { authorId: other }, other).then(() => null, (e: unknown) => e);
    expect([403, 404]).toContain((error as { status?: number } | null)?.status);
  });
});
