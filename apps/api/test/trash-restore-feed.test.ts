import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { deleteRecord, restoreRecord, recordHistory, type Viewer } from '../src/records.js';
import { listTrash, listTrashTypes } from '../src/records/trash.js';
import { TRASH_TEXT } from '../src/records-trash-log.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Корзина в ленте и «Истории» (GitLab #105).
 *
 * Возврат из Корзины не оставлял строки в ленте — кто и когда вернул запись,
 * узнать было нельзя. А «История», из которой собирается лента карточки на
 * доске, не отдавала переносы по доске: два «перенёс карточку» лежали в базе
 * и не были видны.
 */
const MARK = `TRSHFEED-${Date.now()}`;
const SLOW = { timeout: 60000 };
let owner: Viewer;
let id = 0;

beforeAll(async () => {
  owner = { userId: await testActorId(), role: 'owner', isStaff: true };
  const rec = await createTestTask(`${MARK} задача`) as { id: number };
  id = Number(rec.id);
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
});

async function trashActions(): Promise<Array<{ text: string; action: string; authorId: number }>> {
  return (await pool.query(
    `SELECT text, payload->>'action' AS action, author_id AS "authorId"
       FROM record_actions WHERE record_id = $1 AND type = 'system' AND payload->>'kind' = 'trash'
      ORDER BY id`, [id]
  )).rows.map((r) => ({ ...r, authorId: Number(r.authorId) }));
}

describe('Корзина оставляет след в ленте', () => {
  it('удаление и восстановление пишут, кто и что сделал', SLOW, async () => {
    await deleteRecord(id, owner);
    expect(await listTrashTypes(owner)).toContainEqual(expect.objectContaining({ key: 'task' }));
    expect(await listTrash(owner, { q: MARK, type: 'task', limit: 1 })).toMatchObject([{ id }]);
    expect(await listTrash(owner, { q: '№ ' + id, type: 'task' })).toContainEqual(expect.objectContaining({ id }));
    expect(await listTrash(owner, { q: MARK, type: 'deal' })).toEqual([]);
    await restoreRecord(id, owner);
    expect(await listTrash(owner, { q: MARK })).toEqual([]);
    expect(await trashActions()).toEqual([
      { text: TRASH_TEXT.deleted, action: 'deleted', authorId: owner.userId },
      { text: TRASH_TEXT.restored, action: 'restored', authorId: owner.userId },
    ]);
  });

  it('«История» показывает возврат из Корзины и перенос по доске', SLOW, async () => {
    // Перенос на доске, которой уже нет: строка не теряется и не падает.
    await pool.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1, $2, 'system', NULL, $3::jsonb)`,
      [id, owner.userId, JSON.stringify({ kind: 'column_move', boardId: 987654321, columnId: 987654321 })]
    );
    const hist = await recordHistory(id, owner);
    expect(hist.find((h) => h.kind === 'trash' && h.text === TRASH_TEXT.restored)).toBeTruthy();
    expect(hist.find((h) => h.kind === 'board')?.text).toBe('перенёс карточку: доска удалена › колонка удалена');
  });
});
