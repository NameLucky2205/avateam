/**
 * Заметки команды в переписке (GitLab #178): правило ключа ветки без базы и
 * сценарий на живой базе — заметку видит коллега с этой же веткой, не видит
 * посторонний и внешний пользователь; копия ложится в привязанный договор.
 */
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import { pool, bypassConnect, runWithAccount } from '../db.js';
import { addThreadNote, listThreadNotes, threadKeySql, threadNoteInputSchema } from '../email/thread-notes.js';

describe('заметки команды: ключ ветки', () => {
  it('настоящая ветка ищется по thread_id, одиночное письмо — по номеру и только без ветки', () => {
    const params: unknown[] = ['a'];
    expect(threadKeySql('<root@x>', params)).toBe('m.thread_id=$2');
    expect(threadKeySql('single:15', params, 'p')).toBe('p.id=$3 AND p.thread_id IS NULL');
    expect(params).toEqual(['a', '<root@x>', 15]);
  });
  it('«single:» с мусором веткой не считается', () => {
    const params: unknown[] = [];
    expect(threadKeySql('single:abc', params)).toBeNull();
    expect(threadKeySql('single:', params)).toBeNull();
    expect(params).toEqual([]);
  });
  it('пустая и слишком длинная заметка отклоняются на входе', () => {
    expect(threadNoteInputSchema.safeParse({ threadKey: 't', body: '   ' }).success).toBe(false);
    expect(threadNoteInputSchema.safeParse({ threadKey: 't', body: 'x'.repeat(4001) }).success).toBe(false);
    expect(threadNoteInputSchema.parse({ threadKey: ' t ', body: ' Перезвонить ' })).toEqual({ threadKey: 't', body: 'Перезвонить' });
  });
});

it('заметку видит коллега с той же веткой; посторонний и внешний пользователь — нет', async () => {
  const c = await bypassConnect(); const original = pool.query; pool.query = c.query.bind(c);
  try {
    await c.query('BEGIN');
    const tag = 'thread-note-' + Date.now();
    const user = async (suffix: string): Promise<number> => Number((await c.query(
      "INSERT INTO users(account_id,login,name,role) VALUES(1,$1,$2,'owner') RETURNING id", [tag + suffix, 'Имя ' + suffix])).rows[0].id);
    const me = await user('me'); const colleague = await user('colleague'); const stranger = await user('stranger');
    const box = async (owner: number, suffix: string): Promise<number> => Number((await c.query(
      'INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES(1,$1,$2) RETURNING id', [owner, `${tag}${suffix}@test.invalid`])).rows[0].id);
    const myBox = await box(me, 'me'); const colleagueBox = await box(colleague, 'colleague'); await box(stranger, 'stranger');
    const thread = `<${tag}@root>`;
    const mail = async (mailbox: number, threadId: string | null): Promise<number> => Number((await c.query(
      `INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,subject,body_text,thread_id,sent_at)
       VALUES(1,$1,'inbox','in','client@test.invalid',$2,'текст',$3,now()) RETURNING id`, [mailbox, tag, threadId])).rows[0].id);
    const mine = await mail(myBox, thread); const theirs = await mail(colleagueBox, thread);
    // Коллега ведёт эту переписку: его письмо привязано к контакту — ветка для него доверенная.
    const person = Number((await c.query(
      `INSERT INTO records(account_id,object_type_id,title,data,author_id)
       VALUES(1,(SELECT id FROM object_types WHERE account_id=1 AND key='contact'),$1,'{}'::jsonb,$2) RETURNING id`, [tag + 'person', me])).rows[0].id);
    await c.query('UPDATE email_messages SET contact_id=$2 WHERE id=$1', [theirs, person]);
    // Постороннему подбросили письмо с тем же Message-ID ветки: контакта и нашего ответа в нём нет.
    const spoofed = Number((await c.query('SELECT id FROM email_mailboxes WHERE user_id=$1', [stranger])).rows[0].id);
    await mail(spoofed, thread);
    const lonely = await mail(myBox, null);
    const contract = Number((await c.query(
      `INSERT INTO records(account_id,object_type_id,title,data,author_id)
       VALUES(1,(SELECT id FROM object_types WHERE account_id=1 AND key='contract'),$1,'{}'::jsonb,$2) RETURNING id`, [tag + 'contract', me])).rows[0].id);
    await c.query(
      "INSERT INTO communication_links(account_id,source_kind,message_id,record_id,state,rule) VALUES(1,'email',$1,$2,'linked','auto')", [mine, contract]);
    // Считаем письма только в ящиках этого теста: по всему аккаунту число меняют
    // соседние тесты, идущие параллельно, — проверка падала через раз (конвейер main, 23.11.2026).
    const ownMail = 'SELECT count(*) AS n FROM email_messages WHERE account_id=1 AND mailbox_id = ANY($1::bigint[])';
    const boxes = [myBox, colleagueBox, spoofed];
    const sentBefore = Number((await c.query(ownMail, [boxes])).rows[0].n);

    await c.query('SET LOCAL ROLE avateam_app'); await c.query("SET LOCAL app.current_account='1'");
    await runWithAccount(1, async () => {
      const viewer = (userId: number, isStaff = true) => ({ userId, role: 'owner' as const, isStaff });
      const note = await addThreadNote(viewer(me), { threadKey: thread, body: 'Клиент ждёт счёт до пятницы' }, c);
      assert.equal(note.mine, true); assert.equal(note.authorName, 'Имя me');

      // Коллега с этой же веткой в своём ящике заметку видит, чужой для него.
      const seen = await listThreadNotes(viewer(colleague), thread);
      assert.deepEqual(seen.map(n => [n.body, n.authorName, n.mine]), [['Клиент ждёт счёт до пятницы', 'Имя me', false]]);
      // Подброшенное письмо с чужим Message-ID чужих заметок не открывает: видны только свои.
      assert.deepEqual(await listThreadNotes(viewer(stranger), thread), []);
      // Ветки в ящике нет вовсе и внешний пользователь — отказ.
      await assert.rejects(listThreadNotes(viewer(stranger), '<нет-такой-ветки@x>'), /Переписка не найдена/);
      await assert.rejects(listThreadNotes(viewer(me, false), thread), /только сотрудникам/);
      await assert.rejects(addThreadNote(viewer(stranger), { threadKey: '<нет-такой-ветки@x>', body: 'x' }, c), /Переписка не найдена/);
      // Одиночное письмо — своя ветка; чужой номер не подходит.
      await addThreadNote(viewer(me), { threadKey: `single:${lonely}`, body: 'Перезвонить' }, c);
      assert.equal((await listThreadNotes(viewer(me), `single:${lonely}`)).length, 1);
      await assert.rejects(listThreadNotes(viewer(colleague), `single:${lonely}`), /Переписка не найдена/);

      // Клиенту ничего не ушло: писем не прибавилось, в «Исходящих» пусто.
      assert.equal(Number((await c.query(ownMail, [boxes])).rows[0].n), sentBefore);
      // Копия — внутренним комментарием в привязанном договоре.
      const copy = (await c.query("SELECT text, is_hidden, author_id, payload FROM record_actions WHERE record_id=$1 AND type='comment'", [contract])).rows;
      assert.deepEqual(copy.map(r => [r.text, r.is_hidden, Number(r.author_id), r.payload.source]), [['Клиент ждёт счёт до пятницы', true, me, 'mail-note']]);
    });
  } finally { await c.query('ROLLBACK'); pool.query = original; c.release(); }
}, 60000);
