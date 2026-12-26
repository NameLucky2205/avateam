/**
 * Привязка общения к договору и сделке на живой базе (GitLab #292): единственный
 * договор — привязка без человека; два — «уточнить»; перепривязка не меняет
 * событие и видна в истории; сообщение бота идёт по тому же правилу.
 */
import assert from 'node:assert/strict';
import { it } from 'vitest';
import { pool, bypassConnect, runWithAccount } from '../db.js';
import { getContactHistory } from '../contacts.js';
import {
  autoLinkCommunication, linkCandidates, linkDetails, linksOf, recordCommunications, setCommunicationLink,
} from '../crm/communication-links.js';

it('письмо, сообщение и звонок привязываются к договору или сделке по одному правилу', async () => {
  const c = await bypassConnect(); const original = pool.query; pool.query = c.query.bind(c);
  try {
    await c.query('BEGIN');
    const tag = 'comm-link-' + Date.now();
    const me = Number((await c.query("INSERT INTO users(account_id,login,name,role) VALUES(1,$1,'Смотрящий','owner') RETURNING id", [tag])).rows[0].id);
    const box = Number((await c.query('INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES(1,$1,$2) RETURNING id', [me, tag + '@test.invalid'])).rows[0].id);
    const rec = async (type: string, title: string, opts: { org?: number | null; contact?: number | null; deleted?: boolean } = {}): Promise<number> => Number((await c.query(
      `INSERT INTO records(account_id,object_type_id,title,data,counterparty_id,contact_id,author_id,deleted_at)
       VALUES(1,(SELECT id FROM object_types WHERE account_id=1 AND key=$1),$2,'{}'::jsonb,$3,$4,$5,CASE WHEN $6 THEN now() END) RETURNING id`,
      [type, tag + title, opts.org ?? null, opts.contact ?? null, me, opts.deleted === true])).rows[0].id);
    const mail = async (contact: number, thread: string | null = null): Promise<number> => Number((await c.query(
      `INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,contact_id,subject,body_text,thread_id,sent_at)
       VALUES(1,$1,'inbox','in',$2,$3,$4,'текст',$5,now()) RETURNING id`, [box, tag + 'client@test.invalid', contact, tag, thread])).rows[0].id);

    // Один действующий договор (второй — в Корзине, не кандидат).
    const single = await rec('counterparty', 'single');
    const singlePerson = await rec('contact', 'single-person', { org: single });
    const contract = await rec('contract', 'contract', { org: single });
    await rec('contract', 'trashed', { org: single, deleted: true });
    // Два действующих договора и сделка.
    const double = await rec('counterparty', 'double');
    const doublePerson = await rec('contact', 'double-person', { org: double });
    const contractA = await rec('contract', 'A', { org: double });
    const contractB = await rec('contract', 'B', { org: double });
    // Ни договора, ни сделки.
    const empty = await rec('counterparty', 'empty');
    const emptyPerson = await rec('contact', 'empty-person', { org: empty });
    const ticketType = await rec('ticket', 'ticket', { org: single, contact: singlePerson });

    const letter = await mail(singlePerson);
    const unclear = await mail(doublePerson, tag + '-thread');
    const followUp = await mail(doublePerson, tag + '-thread');
    const orphan = await mail(emptyPerson);
    const botMessage = Number((await c.query(
      "INSERT INTO record_actions(record_id,type,direction,channel,text) VALUES($1,'message','in','telegram','вопрос по договору') RETURNING id", [ticketType])).rows[0].id);

    await c.query('SET LOCAL ROLE avateam_app'); await c.query("SET LOCAL app.current_account='1'");
    await runWithAccount(1, async () => {
      const viewer = { userId: me, role: 'owner' as const, isStaff: true };

      // 1. Единственный договор — привязка без действий человека, письмо в ленте договора.
      assert.deepEqual(await autoLinkCommunication(c, 1, { kind: 'email', id: letter }, singlePerson), { state: 'linked', recordId: contract, rule: 'auto' });
      assert((await recordCommunications(contract, viewer)).some(i => 'messageId' in i && i.messageId === letter), 'письма нет в ленте договора');
      // Повторная доставка ничего не меняет.
      assert.equal(await autoLinkCommunication(c, 1, { kind: 'email', id: letter }, singlePerson), null);

      // 2. Два договора — «уточнить», ни к одному не привязано.
      assert.deepEqual(await autoLinkCommunication(c, 1, { kind: 'email', id: unclear }, doublePerson), { state: 'unclear', recordId: null, rule: 'auto' });
      for (const id of [contractA, contractB]) assert.equal((await recordCommunications(id, viewer)).length, 0);
      const inFeed = (await getContactHistory(double, viewer)).actions.find(a => a.messageId === unclear);
      assert.equal(inFeed?.link?.state, 'unclear');
      assert.deepEqual((await linkCandidates(double, viewer)).map(k => k.id).sort(), [contractA, contractB].sort());

      // 3. Кандидатов нет — ни привязки, ни пометки.
      assert.equal(await autoLinkCommunication(c, 1, { kind: 'email', id: orphan }, emptyPerson), null);
      assert.equal((await linksOf(viewer, 'email', [orphan])).size, 0);

      // 4. Ручной выбор: событие не меняется, в истории — кто и куда.
      const before = (await c.query('SELECT subject, body_text, contact_id, folder FROM email_messages WHERE id=$1', [unclear])).rows[0];
      const chosen = await setCommunicationLink(double, viewer, { kind: 'email', id: unclear }, contractA, c);
      assert.deepEqual([chosen.state, chosen.rule, chosen.recordId, chosen.decidedById], ['linked', 'manual', contractA, me]);
      await setCommunicationLink(double, viewer, { kind: 'email', id: unclear }, contractB, c);
      assert.deepEqual((await c.query('SELECT subject, body_text, contact_id, folder FROM email_messages WHERE id=$1', [unclear])).rows[0], before);
      const details = await linkDetails(double, viewer, { kind: 'email', id: unclear });
      assert.deepEqual(details.history.map(h => [h.rule, h.state, h.fromTitle, h.toTitle, h.decidedByName]), [
        ['auto', 'unclear', null, null, null],
        ['manual', 'linked', null, tag + 'A', 'Смотрящий'],
        ['manual', 'linked', tag + 'A', tag + 'B', 'Смотрящий'],
      ]);
      assert.equal((await recordCommunications(contractA, viewer)).length, 0);
      assert.equal((await recordCommunications(contractB, viewer)).length, 1);

      // 5. Продолжение привязанной ветки идёт туда же, хотя кандидатов по-прежнему два.
      assert.deepEqual(await autoLinkCommunication(c, 1, { kind: 'email', id: followUp }, doublePerson), { state: 'linked', recordId: contractB, rule: 'thread' });
      // Ручной выбор правило не перекрывает.
      assert.equal(await autoLinkCommunication(c, 1, { kind: 'email', id: unclear }, doublePerson), null);

      // 6. Сообщение бота — тем же правилом; видно в ленте договора.
      assert.deepEqual(await autoLinkCommunication(c, 1, { kind: 'action', id: botMessage }, singlePerson), { state: 'linked', recordId: contract, rule: 'auto' });
      assert((await recordCommunications(contract, viewer)).some(i => i.id === botMessage && i.channel === 'telegram'));

      // 7. Отказы: не договор и не сделка; чужая карточка; не сотрудник.
      await assert.rejects(setCommunicationLink(double, viewer, { kind: 'email', id: unclear }, ticketType, c), /только к договору или сделке/);
      await assert.rejects(setCommunicationLink(single, viewer, { kind: 'email', id: unclear }, contract, c), /Событие не найдено/);
      await assert.rejects(setCommunicationLink(double, { ...viewer, isStaff: false }, { kind: 'email', id: unclear }, contractA, c), /только сотрудники/);
      // Договор другого клиента целью быть не может.
      await assert.rejects(setCommunicationLink(double, viewer, { kind: 'email', id: unclear }, contract, c), /другому клиенту/);
      // Снятие привязки возвращает «уточнить».
      assert.equal((await setCommunicationLink(double, viewer, { kind: 'email', id: unclear }, null, c)).state, 'unclear');
    });
  } finally { await c.query('ROLLBACK'); pool.query = original; c.release(); }
}, 60000);
