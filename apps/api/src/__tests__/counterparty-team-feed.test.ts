/**
 * Общая лента контрагента на живой базе (GitLab #293): письмо коллеги из
 * рабочего ящика видно по праву на контрагента, из личного — не видно никому,
 * чтение не трогает отметку «прочитано», вложение отдаётся по тем же правам.
 */
import assert from 'node:assert/strict';
import { it } from 'vitest';
import { pool, bypassConnect, runWithAccount } from '../db.js';
import { getContactHistory } from '../contacts.js';
import { contactMailAttachment, contactMailMessage } from '../crm/team-mail.js';
import { setMailboxTeamFeed } from '../email/team-feed.js';

it('письма рабочих ящиков коллег видны по праву на контрагента, личные — нет', async () => {
  const c = await bypassConnect(); const original = pool.query; pool.query = c.query.bind(c);
  try {
    await c.query('BEGIN');
    const tag = 'team-feed-' + Date.now();
    const user = async (suffix: string, role = 'member'): Promise<number> => Number((await c.query(
      'INSERT INTO users(account_id,login,name,role) VALUES(1,$1,$2,$3) RETURNING id', [tag + suffix, 'Имя ' + suffix, role])).rows[0].id);
    const me = await user('me'); const colleague = await user('colleague'); const stranger = await user('stranger');
    const box = async (owner: number, suffix: string): Promise<number> => Number((await c.query(
      'INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES(1,$1,$2) RETURNING id', [owner, `${tag}${suffix}@test.invalid`])).rows[0].id);
    const myBox = await box(me, 'me'); const colleagueBox = await box(colleague, 'colleague');
    const imap = async (owner: number, mailbox: number, suffix: string, flags: { team?: boolean; support?: boolean } = {}): Promise<number> => Number((await c.query(
      `INSERT INTO email_imap_accounts(account_id,user_id,mailbox_id,imap_host,imap_user,team_feed,support_line)
       VALUES(1,$1,$2,'imap.test.invalid',$3,$4,$5) RETURNING id`,
      [owner, mailbox, `${tag}${suffix}@test.invalid`, flags.team === true, flags.support === true])).rows[0].id);
    const work = await imap(colleague, colleagueBox, 'work', { team: true });
    const personal = await imap(colleague, colleagueBox, 'personal');
    const support = await imap(colleague, colleagueBox, 'support', { support: true });
    const rec = async (type: string, title: string, data: Record<string, unknown> = {}, employer: number | null = null, author = me): Promise<number> => Number((await c.query(
      'INSERT INTO records(account_id,object_type_id,title,data,counterparty_id,author_id) VALUES(1,(SELECT id FROM object_types WHERE account_id=1 AND key=$1),$2,$3::jsonb,$4,$5) RETURNING id',
      [type, tag + title, JSON.stringify(data), employer, author])).rows[0].id);
    const org = await rec('counterparty', 'org');
    const person = await rec('contact', 'person', { email: tag + 'client@test.invalid' }, org);
    const otherOrg = await rec('counterparty', 'other');
    const mail = async (mailbox: number, source: number | null, opts: { contact?: number | null; rfc?: string; folder?: string; direction?: string } = {}): Promise<number> => Number((await c.query(
      `INSERT INTO email_messages(account_id,mailbox_id,imap_account_id,folder,direction,from_email,to_addrs,contact_id,subject,body_text,message_id,sent_at,is_read)
       VALUES(1,$1,$2,$3,$4,$5,$6::jsonb,$7,$8,'текст письма',$9,now(),false) RETURNING id`,
      [mailbox, source, opts.folder ?? 'inbox', opts.direction ?? 'in', tag + 'client@test.invalid',
       JSON.stringify([{ email: tag + 'colleague@test.invalid', name: 'Коллега' }]),
       opts.contact === undefined ? person : opts.contact, tag, opts.rfc ?? null])).rows[0].id);
    const fromWork = await mail(colleagueBox, work);
    const sentFromWork = await mail(colleagueBox, work, { direction: 'out', folder: 'sent' });
    const fromSupport = await mail(colleagueBox, support);
    const fromPersonal = await mail(colleagueBox, personal);
    const noSource = await mail(colleagueBox, null);
    const unlinked = await mail(colleagueBox, work, { contact: null });
    const trashed = await mail(colleagueBox, work, { folder: 'trash' });
    const shared = await mail(colleagueBox, work, { rfc: `<${tag}@shared>` });
    const sharedMine = await mail(myBox, null, { rfc: `<${tag}@shared>` });
    const att = Number((await c.query(
      "INSERT INTO email_attachments(message_id,filename,mime_type,size_bytes,storage_key) VALUES($1,'договор.pdf','application/pdf',10,$2) RETURNING id",
      [fromWork, tag + '/key'])).rows[0].id);
    const privateAtt = Number((await c.query(
      "INSERT INTO email_attachments(message_id,filename,storage_key) VALUES($1,'личное.pdf',$2) RETURNING id", [fromPersonal, tag + '/private'])).rows[0].id);

    await c.query('SET LOCAL ROLE avateam_app'); await c.query("SET LOCAL app.current_account='1'");
    await runWithAccount(1, async () => {
      const viewer = { userId: me, role: 'owner' as const, isStaff: true };
      const h = await getContactHistory(org, viewer);
      const mailItems = h.actions.filter(a => a.messageId != null);
      const ids = mailItems.map(a => a.messageId);
      for (const id of [fromWork, sentFromWork, fromSupport, sharedMine]) assert(ids.includes(id), 'нет письма ' + id);
      for (const id of [fromPersonal, noSource, unlinked, trashed, shared]) assert(!ids.includes(id), 'утекло письмо ' + id);
      const colleagueMail = mailItems.find(a => a.messageId === fromWork)!;
      assert.equal(colleagueMail.mine, false);
      assert.equal(colleagueMail.userId, colleague);
      assert.equal(colleagueMail.userName, 'Имя colleague');
      assert.equal(colleagueMail.attachments, 1);
      assert.deepEqual(colleagueMail.to, [{ name: 'Коллега', email: tag + 'colleague@test.invalid' }]);
      assert.equal(mailItems.find(a => a.messageId === sharedMine)!.mine, true);

      // Письмо читается целиком и не помечается прочитанным у владельца.
      const opened = await contactMailMessage(org, viewer, fromWork);
      assert.equal(opened?.files.length, 1);
      assert.equal(opened?.files[0]!.filename, 'договор.pdf');
      assert.equal((await c.query('SELECT is_read FROM email_messages WHERE id=$1', [fromWork])).rows[0].is_read, false);
      assert.equal(await contactMailMessage(org, viewer, fromPersonal), null);
      assert.equal(await contactMailMessage(otherOrg, viewer, fromWork), null, 'письмо доступно через чужого контрагента');

      // Вложение — по тем же правам, и только своего письма.
      assert.equal((await contactMailAttachment(org, viewer, fromWork, att))?.filename, 'договор.pdf');
      assert.equal(await contactMailAttachment(org, viewer, fromPersonal, privateAtt), null);
      assert.equal(await contactMailAttachment(org, viewer, fromWork, privateAtt), null, 'вложение чужого письма по номеру');

      // Внешний пользователь аккаунта переписку команды не видит и письмо не открывает.
      const outsider = { userId: me, role: 'owner' as const, isStaff: false };
      assert.equal((await getContactHistory(org, outsider)).actions.some(a => a.messageId === fromWork), false);
      assert.equal(await contactMailMessage(org, outsider, fromWork), null);
      assert.equal(await contactMailAttachment(org, outsider, fromWork, att), null);

      // Отметку меняет владелец ящика и администратор, посторонний — нет.
      await assert.rejects(setMailboxTeamFeed({ userId: stranger, role: 'member', isStaff: true }, personal, true, {}, c), /Ящик не найден/);
      assert.equal((await getContactHistory(org, viewer)).actions.some(a => a.messageId === fromPersonal), false);
      await setMailboxTeamFeed({ userId: colleague, role: 'member', isStaff: true }, personal, true, {}, c);
      assert((await getContactHistory(org, viewer)).actions.some(a => a.messageId === fromPersonal), 'после отметки письмо не появилось');
      await setMailboxTeamFeed({ userId: me, role: 'owner', isStaff: true }, personal, false, {}, c);
      assert.equal((await getContactHistory(org, viewer)).actions.some(a => a.messageId === fromPersonal), false);
      const audit = (await c.query("SELECT details FROM auth_audit WHERE event='mailbox_team_feed' AND (details->>'sourceId')::bigint=$1 ORDER BY id", [personal])).rows;
      assert.deepEqual(audit.map(r => [Number(r.details.viewerId), r.details.teamFeed]), [[colleague, true], [me, false]]);
    });
  } finally { await c.query('ROLLBACK'); pool.query = original; c.release(); }
}, 60000);
