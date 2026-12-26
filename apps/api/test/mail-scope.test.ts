import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import {
  listFolders, listMessages, listThreads, accountStats, resolveScope,
  type MailViewer, type MailFolderKey,
} from '../src/email/model.js';

/**
 * Разделение почты по подключённым ящикам. Главное требование: письма не должны
 * молча исчезать. Поэтому проверяем не только «фильтр работает», но и инварианты
 * счётчиков: сумма по всем ящикам плюс письма без ящика равна общему числу, а
 * счётчик папки совпадает с длиной её списка при том же выборе ящика.
 */
const MARK = `SCOPE-${Date.now()}`;
let acc: number;
let userId: number;
let mailboxId: number;
let boxA: number;   // подключённый ящик №1
let boxB: number;   // подключённый ящик №2
let viewer: MailViewer;

const EMAIL_A = `${MARK}-a@test.local`;
const EMAIL_B = `${MARK}-b@test.local`;

/** Вставить письмо напрямую — так задаём точную комбинацию папки/направления/ящика. */
async function addMessage(opts: {
  folder: 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash';
  direction: 'in' | 'out';
  imapAccountId: number | null;
  sourceAddress?: string | null;
  fromEmail?: string;
  to?: string[];
  starred?: boolean;
  read?: boolean;
}): Promise<number> {
  const to = (opts.to ?? []).map((email) => ({ name: null, email }));
  const r = await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email,
        to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read, is_starred,
        message_id, imap_account_id, source_address)
     VALUES ($1,$2,$3,$4,'T',$5,$6::jsonb,'[]'::jsonb,'[]'::jsonb,$7,'текст',NULL,$8,$9,$10,$11,$12)
     RETURNING id`,
    [acc, mailboxId, opts.folder, opts.direction, opts.fromEmail ?? 'someone@out.local',
     JSON.stringify(to), `${MARK} письмо`, opts.read ?? true, opts.starred ?? false,
     `<${MARK}-${Math.random().toString(36).slice(2)}@test.local>`,
     opts.imapAccountId, opts.sourceAddress ?? null]
  );
  return Number(r.rows[0].id);
}

beforeAll(async () => {
  acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Scope','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  viewer = { userId, role: 'member' };

  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1,$2,$3,'Scope Tester') RETURNING id`,
    [acc, userId, `${MARK}@avateam.ru`]
  )).rows[0].id as number;

  const mkBox = async (email: string): Promise<number> => (await pool.query(
    `INSERT INTO email_imap_accounts (account_id, user_id, mailbox_id, imap_host, imap_user, imap_pass)
     VALUES ($1,$2,$3,'imap.test.local',$4,'') RETURNING id`,
    [acc, userId, mailboxId, email]
  )).rows[0].id as number;
  boxA = await mkBox(EMAIL_A);
  boxB = await mkBox(EMAIL_B);

  // Ящик A: входящее + отправленное + черновик + избранное.
  await addMessage({ folder: 'inbox', direction: 'in', imapAccountId: boxA, read: false });
  await addMessage({ folder: 'sent', direction: 'out', imapAccountId: boxA, fromEmail: EMAIL_A });
  await addMessage({ folder: 'drafts', direction: 'out', imapAccountId: boxA, fromEmail: EMAIL_A });
  await addMessage({ folder: 'inbox', direction: 'in', imapAccountId: boxA, starred: true });
  // Ящик B: только входящее.
  await addMessage({ folder: 'inbox', direction: 'in', imapAccountId: boxB, read: false });
  // Без прямой привязки, но адрес выдаёт ящик A — должно попасть в A (фолбэк).
  await addMessage({ folder: 'sent', direction: 'out', imapAccountId: null, fromEmail: EMAIL_A });
  await addMessage({ folder: 'inbox', direction: 'in', imapAccountId: null, to: [EMAIL_B] });
  // Совсем ничьё (внутреннее/историческое) — не должно теряться из «Все ящики».
  await addMessage({ folder: 'inbox', direction: 'in', imapAccountId: null, to: ['nobody@else.local'] });
  await addMessage({ folder: 'sent', direction: 'out', imapAccountId: null, fromEmail: 'internal@avateam.ru' });
});

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_imap_accounts WHERE user_id=$1`, [userId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

describe('почта: выбор подключённого ящика', () => {
  it('поиск внутри «Спама» не возвращает совпадения из других папок', async () => {
    const spam = await pool.query(
      `INSERT INTO email_messages
         (account_id, mailbox_id, folder, direction, from_name, from_email,
          to_addrs, cc_addrs, bcc_addrs, subject, body_text, is_read, is_starred, message_id)
       VALUES ($1,$2,'spam','in','T','spam@test.local',
               '[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$3,'текст',true,false,$4)
       RETURNING id`,
      [acc, mailboxId, `${MARK} спам`, `<${MARK}-spam@test.local>`]
    );
    const spamId = Number(spam.rows[0].id);
    try {
      const messages = await listMessages(viewer, 'spam', MARK);
      const threads = await listThreads(viewer, 'spam', MARK);
      expect(messages.map((m) => m.id)).toEqual([spamId]);
      expect(threads).toHaveLength(1);
      expect(threads[0]?.folder).toBe('spam');
      expect(threads[0]?.messageIds).toEqual([spamId]);
    } finally {
      await pool.query('DELETE FROM email_messages WHERE id=$1', [spamId]);
    }
  });

  it('исходящие и черновики видны при выборе ящика (то, что раньше обнулялось)', async () => {
    const scope = await resolveScope(viewer, boxA);
    const folders = await listFolders(viewer, scope);
    const sent = folders.find((f) => f.key === 'sent');
    const drafts = folders.find((f) => f.key === 'drafts');

    // Два отправленных: одно с привязкой, второе подхвачено по адресу отправителя.
    expect(sent?.total).toBe(2);
    expect(drafts?.total).toBe(1);
  });

  it('письмо без привязки попадает в ящик по адресу получателя', async () => {
    const scope = await resolveScope(viewer, boxB);
    const list = await listMessages(viewer, 'inbox', undefined, scope);
    expect(list.length).toBe(2); // своё + подхваченное по адресу в To
  });

  it('счётчик папки совпадает с длиной списка при том же выборе ящика', async () => {
    const keys: MailFolderKey[] = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'starred'];
    for (const boxId of [null, boxA, boxB]) {
      const scope = await resolveScope(viewer, boxId);
      const folders = await listFolders(viewer, scope);
      for (const key of keys) {
        const list = await listMessages(viewer, key, undefined, scope);
        expect(folders.find((f) => f.key === key)?.total, `папка ${key}, ящик ${boxId}`).toBe(list.length);
      }
    }
  });

  it('в режиме «Все ящики» видны ВСЕ письма, включая ничьи', async () => {
    const all = await listFolders(viewer, { kind: 'all' });
    const inbox = all.find((f) => f.key === 'inbox');
    expect(inbox?.total).toBe(5);
    expect(inbox?.total).toBe(inbox?.totalAll);
  });

  it('выбор ящика показывает не больше, чем «Все ящики», и сообщает, сколько скрыто', async () => {
    const scope = await resolveScope(viewer, boxA);
    const folders = await listFolders(viewer, scope);
    for (const f of folders) {
      expect(f.total, `папка ${f.key}`).toBeLessThanOrEqual(f.totalAll);
    }
    const sent = folders.find((f) => f.key === 'sent');
    // Всего 3 отправленных, ящику A принадлежат 2 — интерфейс обязан показать «ещё 1».
    expect(sent?.totalAll).toBe(3);
    expect((sent?.totalAll ?? 0) - (sent?.total ?? 0)).toBe(1);
  });

  it('письма без ящика достижимы отдельной группой и не теряются', async () => {
    const scope = await resolveScope(viewer, 'unassigned');
    const folders = await listFolders(viewer, scope);
    const un = folders.reduce((sum, f) => sum + (f.key === 'starred' ? 0 : f.total), 0);
    // Только по-настоящему ничьи: два письма, чьи адреса не совпали ни с одним ящиком.
    expect(un).toBe(2);

    const stats = await accountStats(viewer);
    expect(stats.unassigned).not.toBeNull();
  });

  it('сумма по ящикам и «без ящика» равна общему числу — письма не теряются и не двоятся', async () => {
    const keys: MailFolderKey[] = ['inbox', 'sent', 'drafts', 'archive', 'trash'];
    const all = await listFolders(viewer, { kind: 'all' });
    const scopeA = await resolveScope(viewer, boxA);
    const scopeB = await resolveScope(viewer, boxB);
    const scopeUn = await resolveScope(viewer, 'unassigned');
    const [fa, fb, fu] = await Promise.all([
      listFolders(viewer, scopeA), listFolders(viewer, scopeB), listFolders(viewer, scopeUn),
    ]);
    for (const key of keys) {
      const sum = [fa, fb, fu].reduce((acc, list) => acc + (list.find((f) => f.key === key)?.total ?? 0), 0);
      expect(sum, `папка ${key}`).toBe(all.find((f) => f.key === key)?.total ?? 0);
    }
  });

  it('общий счётчик переключателя не сумма строк, а отдельный подсчёт', async () => {
    const stats = await accountStats(viewer);
    const summed = stats.boxes.reduce((s, b) => s + b.total, 0) + (stats.unassigned?.total ?? 0);
    expect(stats.all.total).toBe(summed); // при непересекающихся адресах суммы совпадают
    expect(stats.all.total).toBe(9);
  });

  it('чужой или несуществующий ящик не притворяется фильтром', async () => {
    const scope = await resolveScope(viewer, 999_999_999);
    expect(scope.kind).toBe('all');
  });
});
