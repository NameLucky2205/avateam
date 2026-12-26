import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { batchAction, moveTo, removeMessage, type MailViewer } from '../src/email/model.js';

/**
 * Массовое удаление писем.
 *
 * Регресс: в корзине «Удалить» выделенных писем было no-op — batchAction
 * безусловно ставил folder='trash', то есть письма «удалялись» сами в себя и
 * оставались на месте. Одиночное удаление (removeMessage) при этом с самого
 * начала работало правильно: из корзины — окончательно, иначе → в корзину.
 * Проверяем, что массовое действие подчиняется тому же правилу.
 */
const MARK = `TRASH-${Date.now()}`;
let acc: number;
let userId: number;
let mailboxId: number;
let viewer: MailViewer;

async function addMessage(folder: 'inbox' | 'trash' | 'archive'): Promise<number> {
  const r = await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email,
        to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read, is_starred, message_id)
     VALUES ($1,$2,$3,'in','T','someone@out.local','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,
             $4,'текст',NULL,TRUE,FALSE,$5)
     RETURNING id`,
    [acc, mailboxId, folder, `${MARK} письмо`,
     `<${MARK}-${Math.random().toString(36).slice(2)}@test.local>`]
  );
  return Number(r.rows[0].id);
}

/** Папка письма или null, если письма больше нет. */
async function folderOf(id: number): Promise<string | null> {
  const r = await pool.query(`SELECT folder FROM email_messages WHERE id=$1`, [id]);
  return (r.rows[0]?.folder as string | undefined) ?? null;
}

beforeAll(async () => {
  acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Trash','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  viewer = { userId, role: 'member' };

  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1,$2,$3,'Trash Tester') RETURNING id`,
    [acc, userId, `${MARK}@avateam.ru`]
  )).rows[0].id as number;
});

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

describe('массовое удаление писем', () => {
  it('из обычной папки — перенос в корзину, письмо остаётся', async () => {
    const id = await addMessage('inbox');
    await batchAction(viewer, [id], 'trash');
    expect(await folderOf(id)).toBe('trash');
  });

  it('ИЗ КОРЗИНЫ — удаление окончательное (раньше было no-op)', async () => {
    const id = await addMessage('trash');
    await batchAction(viewer, [id], 'trash');
    expect(await folderOf(id)).toBeNull();
  });

  it('смешанная выборка: из корзины удаляются, остальные переносятся', async () => {
    const inTrash = await addMessage('trash');
    const inInbox = await addMessage('inbox');
    const inArchive = await addMessage('archive');

    await batchAction(viewer, [inTrash, inInbox, inArchive], 'trash');

    expect(await folderOf(inTrash)).toBeNull();
    expect(await folderOf(inInbox)).toBe('trash');
    expect(await folderOf(inArchive)).toBe('trash');
  });

  it('повторное удаление уже перенесённого письма добивает его окончательно', async () => {
    const id = await addMessage('inbox');
    await batchAction(viewer, [id], 'trash');   // → корзина
    await batchAction(viewer, [id], 'trash');   // → удалить навсегда
    expect(await folderOf(id)).toBeNull();
  });

  it('чужие письма не трогаются (фильтр по mailbox_id)', async () => {
    const otherMailbox = (await pool.query(
      `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
       VALUES ($1,$2,$3,'Other') RETURNING id`,
      [acc, userId, `${MARK}-other@avateam.ru`]
    )).rows[0].id as number;
    const alien = (await pool.query(
      `INSERT INTO email_messages
         (account_id, mailbox_id, folder, direction, from_name, from_email,
          to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read, is_starred, message_id)
       VALUES ($1,$2,'trash','in','T','x@out.local','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,
               $3,'текст',NULL,TRUE,FALSE,$4)
       RETURNING id`,
      [acc, otherMailbox, `${MARK} чужое`, `<${MARK}-alien@test.local>`]
    )).rows[0].id as number;

    await batchAction(viewer, [alien], 'trash');
    expect(await folderOf(alien)).toBe('trash'); // цело

    await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [otherMailbox]);
    await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [otherMailbox]);
  });
});

describe('защита исходящих писем при смене папки', () => {
  it('не прячет письмо без подтверждения доставки и не перемещает часть выборки', async () => {
    const id = await addMessage('inbox');
    const other = await addMessage('trash');
    await pool.query(`UPDATE email_messages SET folder='outbox', direction='out',
      send_claimed_at=now(), next_send_at=NULL WHERE id=$1`, [id]);
    for (const change of [
      () => moveTo(viewer, id, 'drafts'),
      () => moveTo(viewer, id, 'archive'),
      () => removeMessage(viewer, id),
      () => batchAction(viewer, [other, id], 'trash'),
      () => batchAction(viewer, [other, id], 'archive'),
      () => batchAction(viewer, [other, id], 'move', 'inbox'),
    ]) await expect(change()).rejects.toMatchObject({ status: 409 });
    expect(await folderOf(id)).toBe('outbox');
    expect(await folderOf(other)).toBe('trash');
    await expect(batchAction(viewer, [other], 'move', 'outbox')).rejects.toMatchObject({ status: 400 });
  });

  it('после подтверждения архив доступен, вернуть отправленное письмо в черновики нельзя', async () => {
    const id = await addMessage('archive');
    await pool.query(`UPDATE email_messages SET folder='sent', direction='out', sent_at=now() WHERE id=$1`, [id]);
    await moveTo(viewer, id, 'archive');
    await expect(moveTo(viewer, id, 'drafts')).rejects.toMatchObject({ status: 409 });
    expect(await folderOf(id)).toBe('archive');
  });
});
