// Жучок №189: правка комментария теряла оформление — жирное слово после
// «Сохранить» становилось обычным текстом.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { addComment } from '../records.js';
import { editComment } from '../comments.js';

const MARK = `RICHEDIT${Date.now()}`;
const SLOW = { timeout: 60000 };
let user = 0;
let record = 0;

beforeAll(async () => {
  const acc = await accountId();
  user = (await pool.query(
    // Не owner: фикстуры соседних тестов берут «первого владельца» аккаунта.
    `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,'Автор','admin') RETURNING id`, [acc, `${MARK}u`]
  )).rows[0].id;
  record = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id)
     SELECT $1, id, $2, $3 FROM object_types WHERE account_id=$1 AND key='task' RETURNING id`,
    [acc, `${MARK} запись`, user]
  )).rows[0].id;
}, 60000);

afterAll(async () => {
  if (record) await pool.query('DELETE FROM records WHERE id=$1', [record]);
  // addComment пишет record.comment_added от имени тестового автора.
  if (user) await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = $1', [user]);
  if (user) await pool.query('DELETE FROM users WHERE id=$1', [user]);
  await pool.end();
}, 60000);

const viewer = () => ({ userId: user, role: 'admin' as const, isStaff: true });

async function lastComment(): Promise<{ id: number; text: string; html: string | null; history: unknown[] }> {
  const row = (await pool.query(
    `SELECT id, text, payload->>'html' AS html, edit_history AS history FROM record_actions
      WHERE record_id=$1 AND type='comment' ORDER BY id DESC LIMIT 1`, [record]
  )).rows[0];
  return { ...row, history: row.history ?? [] };
}

describe('правка оформленного комментария', () => {
  it('сохраняет новую разметку, очищенную сервером, а прежнюю — в истории правок', SLOW, async () => {
    await addComment(record, 'Было важно', user, { html: '<p>Было <strong>важно</strong></p>', viewer: viewer() });
    const before = await lastComment();
    await editComment(before.id, 'Стало важно', viewer(), '<p>Стало <strong>важно</strong><script>x()</script></p>');
    const after = await lastComment();
    expect(after.html).toBe('<p>Стало <strong>важно</strong></p>');
    expect(after.text).toBe('Стало важно');
    expect(after.history).toEqual([expect.objectContaining({ text: 'Было важно', html: '<p>Было <strong>важно</strong></p>' })]);
  });

  it('правка простым текстом снимает прежнее оформление, как раньше', SLOW, async () => {
    const { id } = await lastComment();
    await editComment(id, 'Просто текст', viewer());
    expect((await lastComment()).html).toBeNull();
  });
});
