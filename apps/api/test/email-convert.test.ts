import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { runWithPermissionRole } from '../src/permission-context.js';
import { accountId } from '../src/metamodel.js';
import * as mailFiles from '../src/email/attach-mail-files.js';
import { convertMessage } from '../src/email/convert.js';
import type { MailViewer } from '../src/email/model.js';

/**
 * Письмо → сделка/договор: организация — в справочник контрагентов.
 *
 * Регресс: юрлицо из формы конвертации заводилось контактом с kind='Компания',
 * а контрагентом сделки становился человек. В справочнике контрагентов
 * организации не было, договор и уровень SLA её не видели.
 */
const SLOW = { timeout: 60000 };
const MARK = `CONV-${Date.now()}`;
let acc: number;
let userId: number;
let mailboxId: number;
let viewer: MailViewer;

async function addMessage(): Promise<number> {
  return Number((await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email,
        to_addrs, cc_addrs, bcc_addrs, subject, body_text, body_html, is_read, is_starred, message_id)
     VALUES ($1,$2,'inbox','in','Клиент',$3,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,
             $4,'Хотим подключиться',NULL,TRUE,FALSE,$5)
     RETURNING id`,
    [acc, mailboxId, `${MARK.toLowerCase()}@client.test`, `${MARK} заявка`,
     `<${MARK}-${Math.random().toString(36).slice(2)}@test.local>`]
  )).rows[0].id);
}

async function row(id: number): Promise<{ key: string; counterparty_id: number | null; contact_id: number | null }> {
  return (await pool.query(
    `SELECT ot.key, r.counterparty_id, r.contact_id FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id WHERE r.id = $1`, [id]
  )).rows[0];
}

beforeAll(async () => {
  acc = await accountId();
  userId = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Conv','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id);
  viewer = { userId, role: 'admin' };
  // Как на проде: сотрудник в основной команде — клиентов (контакты и
  // контрагенты кладутся в неё) он видит и может ставить в сделку.
  await pool.query(
    `INSERT INTO team_members (team_id, user_id) SELECT id, $2 FROM teams WHERE account_id=$1 AND is_default LIMIT 1`,
    [acc, userId]
  );
  mailboxId = Number((await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1,$2,$3,'Conv Tester') RETURNING id`,
    [acc, userId, `${MARK}@avateam.ru`]
  )).rows[0].id);
});

afterAll(async () => {
  const ids = (await pool.query(
    `SELECT id FROM records WHERE author_id = $1 OR title LIKE $2 OR data->>'email' LIKE $3`,
    [userId, `${MARK}%`, `${MARK.toLowerCase()}%`]
  )).rows.map((r) => r.id);
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = $1', [userId]);
  await pool.query('DELETE FROM email_messages WHERE mailbox_id = $1', [mailboxId]);
  if (ids.length) {
    await pool.query('UPDATE records SET counterparty_id = NULL, contact_id = NULL WHERE id = ANY($1::bigint[])', [ids]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [ids]);
  }
  await pool.query('DELETE FROM email_mailboxes WHERE id = $1', [mailboxId]);
  await pool.query('DELETE FROM team_members WHERE user_id = $1', [userId]);
  await pool.query('DELETE FROM users WHERE id = $1', [userId]);
}, 60000);

describe('Конвертация письма (живая база)', () => {
  it('организация — контрагент сделки, человек — контакт и «Работает у»', SLOW, async () => {
    const res = await convertMessage(viewer, await addMessage(), {
      target: 'deal', nextAction: 'Подготовить предложение', title: '', contactName: 'Ирина', contactEmail: `${MARK.toLowerCase()}@client.test`,
      companyName: `${MARK} ООО «Ромашка»`,
    });
    expect(res.companyId).not.toBeNull();
    expect((await row(res.companyId!)).key).toBe('counterparty');
    expect(await row(res.recordId)).toMatchObject({ key: 'deal', counterparty_id: res.companyId, contact_id: res.contactId });
    expect((await row(res.contactId)).counterparty_id).toBe(res.companyId);
  });

  it('та же организация другим регистром — не дубль', SLOW, async () => {
    const first = await convertMessage(viewer, await addMessage(), {
      target: 'contract', title: 'Договор', contactName: 'Ирина', contactEmail: `${MARK.toLowerCase()}@client.test`,
      companyName: `${MARK} ООО «Лютик»`,
    });
    const again = await convertMessage(viewer, await addMessage(), {
      target: 'deal', nextAction: 'Подготовить предложение', title: 'Ещё', contactName: 'Ирина', contactEmail: `${MARK.toLowerCase()}@client.test`,
      companyName: `  ${MARK.toLowerCase()} ооо «лютик» `,
    });
    expect(again.companyId).toBe(first.companyId);
  });

  it('без организации контрагент — сам человек, как раньше', SLOW, async () => {
    const res = await convertMessage(viewer, await addMessage(), {
      target: 'deal', nextAction: 'Подготовить предложение', title: '', contactName: 'Ирина', contactEmail: `${MARK.toLowerCase()}@client.test`,
    });
    expect(res.companyId).toBeNull();
    expect((await row(res.recordId)).counterparty_id).toBe(res.contactId);
  });
});

describe('Конвертация с файлами', () => {
  const attachment = async () => {
    const id = await addMessage();
    await pool.query(
      `INSERT INTO email_attachments (message_id,filename,mime_type,size_bytes,storage_key,sha256)
       VALUES ($1,'Файл.pdf','application/pdf',150,$2,'test-digest')`, [id, MARK + '/attachment']);
    return id;
  };
  it.each(['contract', 'deal', 'task', 'ticket'] as const)('передаёт ключ и хеш файла в %s и ленту', async target => {
    const id = await attachment();
    const res = await convertMessage(viewer, id, {
      target, title: MARK + target, contactName: MARK, contactEmail: MARK.toLowerCase() + '-file@client.test',
      copyAttachments: true, nextAction: 'Назначить встречу',
    });
    expect(res.attachmentsCopied).toBe(1);
    const files = await pool.query(
      `SELECT f.storage_key, f.sha256, f.id, a.payload->'files' AS files
         FROM record_attachments f JOIN record_actions a ON a.record_id = f.record_id
        WHERE f.record_id=$1 AND a.payload->>'messageId'=$2`, [res.recordId, String(id)]);
    expect(files.rows).toHaveLength(1);
    expect(files.rows[0]).toMatchObject({
      storage_key: MARK + '/attachment', sha256: 'test-digest',
      files: [{ attachmentId: Number(files.rows[0].id), name: 'Файл.pdf' }],
    });
    if (target === 'ticket') {
      expect(res.created).toBe(true);
      const next = await convertMessage(viewer, await attachment(), {
        target, title: MARK, contactName: MARK, contactEmail: MARK.toLowerCase() + '-file@client.test',
        copyAttachments: false,
      });
      expect(next).toMatchObject({ created: false, recordId: res.recordId, attachmentsCopied: 0 });
    }
  }, 60000);

  it('сбой переноса откатывает создание договора и позволяет повторить', SLOW, async () => {
    const id = await attachment();
    const args = {
      requestKey: MARK + '-fail', target: 'contract' as const, title: MARK + '-fail', number: MARK + '-fail',
      contactName: '', withContact: false, copyAttachments: true,
    };
    const mock = vi.spyOn(mailFiles, 'attachMailFiles').mockRejectedValueOnce(new Error('Файл недоступен'));
    try {
      await expect(convertMessage(viewer, id, args)).rejects.toThrow('Файл недоступен');
    } finally { mock.mockRestore(); }
    const count = async () => (await pool.query('SELECT id FROM records WHERE account_id=$1 AND title=$2', [acc, args.title])).rowCount;
    expect(await count()).toBe(0);
    const saved = await convertMessage(viewer, id, args);
    expect(await convertMessage(viewer, id, args)).toEqual(saved);
    expect(await count()).toBe(1);
  });

  it('параллельные повторы без номера оставляют один договор, один файл и одно действие', SLOW, async () => {
    const id = await attachment();
    const args = {
      requestKey: MARK + '-parallel', target: 'contract' as const, title: MARK + '-parallel',
      contactName: MARK + ' Клиент', contactEmail: MARK.toLowerCase() + '-parallel@client.test',
      companyName: MARK + ' Организация', copyAttachments: true,
    };
    const send = () => convertMessage(viewer, id, args);
    const [first, second] = await Promise.all([send(), send()]);
    expect(second).toEqual(first);
    expect(await send()).toEqual(first);
    const count = async (title: string) => (await pool.query(
      'SELECT id FROM records WHERE account_id=$1 AND title=$2', [acc, title])).rowCount;
    expect(await count(args.title)).toBe(1);
    expect(await count(args.companyName)).toBe(1);
    expect((await pool.query('SELECT id FROM record_attachments WHERE record_id=$1', [first.recordId])).rowCount).toBe(1);
    expect((await pool.query("SELECT id FROM record_actions WHERE record_id=$1 AND payload->>'messageId'=$2",
      [first.recordId, String(id)])).rowCount).toBe(1);
    await expect(convertMessage(viewer, id, { ...args, amount: 100 })).rejects.toMatchObject({ status: 409 });
    await expect(convertMessage(viewer, await addMessage(), args)).rejects.toMatchObject({ status: 409 });
    const other = await convertMessage(viewer, id, { ...args, requestKey: MARK + '-new' });
    expect(other.recordId).not.toBe(first.recordId);
    expect(await count(args.title)).toBe(2);
  });

  it('не отвечает по старому ключу после удаления записи или потери доступа к письму', SLOW, async () => {
    const id = await addMessage();
    const args = { requestKey: MARK + '-hidden', target: 'contract' as const, title: MARK + '-hidden', contactName: '', withContact: false };
    const saved = await convertMessage(viewer, id, args);
    const other = Number((await pool.query(
      "INSERT INTO users (account_id,login,name,surname) VALUES ($1,$2,'Other','Tester') RETURNING id",
      [acc, MARK + '-other'])).rows[0].id);
    try {
      await expect(convertMessage({ ...viewer, userId: other }, id, args)).rejects.toMatchObject({ status: 404 });
    } finally {
      await pool.query('DELETE FROM email_mailboxes WHERE user_id=$1', [other]);
      await pool.query('DELETE FROM users WHERE id=$1', [other]);
    }
    await pool.query('UPDATE records SET deleted_at=now() WHERE id=$1', [saved.recordId]);
    await expect(convertMessage(viewer, id, args)).rejects.toMatchObject({ status: 404 });
    expect((await pool.query('SELECT id FROM records WHERE account_id=$1 AND title=$2', [acc, args.title])).rowCount).toBe(1);
  });

  it('при повторе применяет новую роль к созданию договора и к видимости связанного контакта', SLOW, async () => {
    const id = await addMessage();
    const args = {
      requestKey: MARK + '-role', target: 'contract' as const, title: MARK + '-role',
      contactName: MARK + ' Клиент', contactEmail: MARK.toLowerCase() + '-role@client.test',
    };
    const send = () => runWithAccount(acc, () => runWithPermissionRole(userId, () => convertMessage(viewer, id, args)));
    const saved = await send();
    const roleId = Number((await pool.query(
      'INSERT INTO permission_roles(account_id,key,name) VALUES($1,$2,$2) RETURNING id', [acc, MARK + '-role'])).rows[0].id);
    try {
      await pool.query('UPDATE users SET permission_role_id=$1 WHERE id=$2', [roleId, userId]);
      await expect(send()).rejects.toMatchObject({ status: 403 });
      await pool.query(
        `INSERT INTO permission_role_rules(account_id,permission_role_id,object_type_id,can_view,can_create,row_scope)
         SELECT $1,$2,id,true,true,'all' FROM object_types WHERE account_id=$1 AND key='contract'`, [acc, roleId]);
      await expect(send()).rejects.toMatchObject({ status: 404 });
    } finally {
      await pool.query('UPDATE users SET permission_role_id=NULL WHERE id=$1', [userId]);
      await pool.query('DELETE FROM permission_roles WHERE id=$1', [roleId]);
    }
    expect(await send()).toEqual(saved);
  });

  it('повтор создания обращения возвращает прежний ответ вместе с числом файлов', SLOW, async () => {
    const id = await attachment();
    const args = {
      requestKey: MARK + '-ticket', target: 'ticket' as const, title: '', contactName: MARK,
      contactEmail: MARK.toLowerCase() + '-ticket@client.test', copyAttachments: true,
    };
    const saved = await convertMessage(viewer, id, args);
    expect(saved).toMatchObject({ created: true, attachmentsCopied: 1 });
    expect(await convertMessage(viewer, id, args)).toEqual(saved);
  });
});
