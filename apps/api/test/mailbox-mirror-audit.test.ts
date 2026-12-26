import { beforeAll,afterAll,describe,expect,it } from 'vitest';
import { pool,runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import {
  addMailboxMirror,removeMailboxMirror,listMirrorSources,listMailboxMirrors,
  mirrorMessages,mirrorMessage,mirrorAttachment,setMirrorRead,type MirrorViewer,
} from '../src/email/mailbox-mirrors.js';

// Реальная БД — только CI. Синтетические письма и пользователи независимы
// от общих фикстур; проверяем транзакции и RLS, а не только форму SQL.
const SLOW={ timeout:60000 };
const MARK=`MIRRORAUDIT${Date.now()}`;
const context={ login:MARK+'admin',ip:'203.0.113.7',userAgent:'mailbox-audit-ci' };
let acc: number;
let viewer: MirrorViewer;
let ownerId: number;
let mailboxId: number;
let sourceId: number;
let messageId: number;
let attachmentId: number;

beforeAll(async () => {
  acc=await accountId();
  const person=async (role: string) => Number((await pool.query(
    `INSERT INTO users(account_id,login,name,role,kind) VALUES($1,$2,$2,$3,'staff') RETURNING id`,
    [acc,MARK+role,role],
  )).rows[0].id);
  ownerId=await person('member');
  viewer={ userId:await person('admin'),role:'admin',isStaff:true };
  mailboxId=Number((await pool.query(
    'INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES($1,$2,$3) RETURNING id',
    [acc,ownerId,MARK+'@example.test'],
  )).rows[0].id);
  sourceId=Number((await pool.query(
    `INSERT INTO email_imap_accounts(account_id,user_id,mailbox_id,imap_host,imap_user,enabled)
     VALUES($1,$2,$3,'imap.example.test',$4,false) RETURNING id`,[acc,ownerId,mailboxId,MARK+'@example.test'],
  )).rows[0].id);
  messageId=Number((await pool.query(
    `INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,subject,body_text,is_read,imap_account_id)
     VALUES($1,$2,'inbox','in','sender@example.test','synthetic subject','synthetic-private-body',true,$3) RETURNING id`,
    [acc,mailboxId,sourceId],
  )).rows[0].id);
  attachmentId=Number((await pool.query(
    `INSERT INTO email_attachments(message_id,filename,storage_key,size_bytes) VALUES($1,'synthetic.txt','audit-fixture',4) RETURNING id`,
    [messageId],
  )).rows[0].id);
},SLOW.timeout);

afterAll(async () => {
  if (!viewer) return;
  await pool.query("DELETE FROM auth_audit WHERE account_id=$1 AND details->>'viewerId'=$2",[acc,String(viewer.userId)]);
  await pool.query('DELETE FROM email_mailbox_mirrors WHERE account_id=$1 AND viewer_id=$2',[acc,viewer.userId]);
  if (mailboxId) await pool.query('DELETE FROM email_mailboxes WHERE id=$1',[mailboxId]);
  if (sourceId) await pool.query('DELETE FROM email_imap_accounts WHERE id=$1',[sourceId]);
  await pool.query('DELETE FROM users WHERE account_id=$1 AND id=ANY($2::bigint[])',[acc,[viewer.userId,ownerId]]);
},SLOW.timeout);

describe('журнал административного просмотра почты (#203)',() => {
  it('сохраняет все события и владельца после удаления просмотра, не копирует письма и запросы',SLOW,async () => {
    await runWithAccount(acc,async () => {
      await listMirrorSources(viewer,context);
      const mirror=await addMailboxMirror(viewer,sourceId,context);
      await listMailboxMirrors(viewer,context);
      await mirrorMessages(viewer,mirror.id,{ folder:'inbox' },context);
      const search=await mirrorMessages(viewer,mirror.id,{ folder:'inbox',q:'synthetic-private-body' },context);
      expect(search.messages.map(m => Number(m.id))).toContain(messageId);
      await mirrorMessage(viewer,mirror.id,messageId,context);
      await mirrorAttachment(viewer,mirror.id,messageId,attachmentId,context);
      await setMirrorRead(viewer,mirror.id,messageId,false,context);
      await removeMailboxMirror(viewer,mirror.id,context);

      const rows=(await pool.query(
        `SELECT event,login,ip,details FROM auth_audit WHERE account_id=$1 AND details->>'viewerId'=$2 ORDER BY id`,
        [acc,String(viewer.userId)],
      )).rows;
      expect(rows.map(r => r.event)).toEqual([
        'mailbox_mirror_sources','mailbox_mirror_added','mailbox_mirror_list','mailbox_mirror_folder',
        'mailbox_mirror_search','mailbox_mirror_opened','mailbox_mirror_attachment','mailbox_mirror_read_marked','mailbox_mirror_removed',
      ]);
      expect(rows.every(r => r.login===context.login && r.ip===context.ip)).toBe(true);
      expect(rows.filter(r => r.details.sourceId).every(r => r.details.ownerId===ownerId && r.details.sourceId===sourceId)).toBe(true);
      expect(JSON.stringify(rows)).not.toMatch(/synthetic-private-body|synthetic subject|sender@example|synthetic\.txt/);
      expect((await pool.query('SELECT * FROM email_mailbox_mirrors WHERE id=$1',[mirror.id])).rows).toHaveLength(0);
      expect((await pool.query('SELECT * FROM email_mailbox_mirror_reads WHERE mirror_id=$1',[mirror.id])).rows).toHaveLength(0);
      expect((await pool.query('SELECT is_read FROM email_messages WHERE id=$1',[messageId])).rows[0].is_read).toBe(true);
      const outside=await runWithAccount(acc+1000000,() => pool.query(
        "SELECT id FROM auth_audit WHERE details->>'viewerId'=$1",[String(viewer.userId)],
      ));
      expect(outside.rows).toHaveLength(0);
    });
  });

  it('сбой аудита откатывает подключение и удаление просмотра',SLOW,async () => {
    // PostgreSQL не принимает NUL в text: ошибка INSERT журнала возникает
    // после изменения подписки. Вся транзакция обязана откатиться.
    const badContext={ ...context,login:'bad\0login' };
    await expect(addMailboxMirror(viewer,sourceId,badContext)).rejects.toMatchObject({ status:503 });
    expect((await pool.query('SELECT id FROM email_mailbox_mirrors WHERE viewer_id=$1 AND source_id=$2',[viewer.userId,sourceId])).rows).toHaveLength(0);
    const mirror=await addMailboxMirror(viewer,sourceId,context);
    await expect(removeMailboxMirror(viewer,mirror.id,badContext)).rejects.toMatchObject({ status:503 });
    expect((await pool.query('SELECT id FROM email_mailbox_mirrors WHERE id=$1',[mirror.id])).rows).toHaveLength(1);
    await expect(mirrorMessage(viewer,mirror.id,messageId,badContext)).rejects.toMatchObject({ status:503 });
    await expect(setMirrorRead(viewer,mirror.id,messageId,false,badContext)).rejects.toMatchObject({ status:503 });
    expect((await pool.query('SELECT * FROM email_mailbox_mirror_reads WHERE mirror_id=$1',[mirror.id])).rows).toHaveLength(0);
    await removeMailboxMirror(viewer,mirror.id,context);
  });
});
