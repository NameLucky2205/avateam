import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { saveDraft, type MailViewer } from '../src/email/model.js';

/**
 * Жучок №194: окно письма, закрываясь после отправки, сохраняло черновик ещё
 * раз. Строки в «Черновиках» уже не было — сохранение заводило новую, и в папке
 * оставалась копия отправленного письма без текста и вложений.
 */
const SLOW = { timeout: 60000 };
const MARK = `DRAFTSENT-${Date.now()}`;
let userId: number;
let mailboxId: number;
let viewer: MailViewer;

const draftsCount = async (): Promise<number> => Number((await pool.query(
  `SELECT count(*) AS n FROM email_messages WHERE mailbox_id=$1 AND folder='drafts'`, [mailboxId]
)).rows[0].n);

beforeAll(async () => {
  const acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Draft','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  viewer = { userId, role: 'member' };
  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address) VALUES ($1,$2,$3) RETURNING id`,
    [acc, userId, `${MARK.toLowerCase()}@avateam.ru`]
  )).rows[0].id as number;
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

describe('черновик после отправки', () => {
  it('ушедший в «Исходящие» черновик повторно не сохраняется и копии не оставляет', SLOW, async () => {
    const draft = await saveDraft(viewer, { to: 'client@example.test', subject: 'Акт', text: 'Тело письма' });
    await pool.query(`UPDATE email_messages SET folder='outbox' WHERE id=$1`, [draft.id]);

    await expect(saveDraft(viewer, { to: 'client@example.test', subject: 'Акт', text: '', draftId: draft.id }))
      .rejects.toMatchObject({ status: 409 });
    expect(await draftsCount()).toBe(0);
    const kept = (await pool.query(`SELECT body_text FROM email_messages WHERE id=$1`, [draft.id])).rows[0];
    expect(kept.body_text).toBe('Тело письма');
  });

  it('удалённый черновик заводится заново — набранное в окне не теряется', SLOW, async () => {
    const draft = await saveDraft(viewer, { to: '', subject: 'Счёт', text: 'Текст' });
    await pool.query(`DELETE FROM email_messages WHERE id=$1`, [draft.id]);
    const again = await saveDraft(viewer, { to: '', subject: 'Счёт', text: 'Текст', draftId: draft.id });
    expect(again.id).not.toBe(draft.id);
    expect(await draftsCount()).toBe(1);
  });
});
