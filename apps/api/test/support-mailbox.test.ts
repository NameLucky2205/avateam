import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { simpleParser } from 'mailparser';
import { syncRowById } from '../src/email/imap-accounts.js';
import { insertInbound } from '../src/email/imap-ingest.js';
import * as mailFiles from '../src/email/attach-mail-files.js';

import { pool, runWithAccount, tx } from '../src/db.js';
import { executeWorkflow } from '../src/workflows/engine.js';
import * as replies from '../src/channels/bots/reply.js';
import { handleEvent } from '../src/worker.js';
import * as rules from '../src/workflows/model.js';
import * as deliveries from '../src/webhooks/delivery.js';
import { getRecord, listRecords } from '../src/records.js';
import { accountId } from '../src/metamodel.js';
import { routeSupportEmail, type SupportMail } from '../src/email/support-inbox.js';
import { markTicketSpam } from '../src/helpdesk/spam.js';
import { communicationQueueDetail } from '../src/channels/communication-queue.js';
import { replyToClient } from '../src/channels/bots/reply.js';
import { deliverySql } from '../src/helpdesk/delivery.js';
import { CLIENT_WAITING_EXISTS } from '../src/helpdesk/waiting.js';
import { testActorId } from './task-fixture.js';

/**
 * Ящик поддержки на живой базе: письмо клиента → обращение, продолжение
 * переписки по тегу и In-Reply-To, ответ из карточки → «Исходящие» ящика.
 */
const SLOW = { timeout: 60000 };
const RUN = Date.now();
const MARK = `it-support-${RUN}`;
const CLIENT = `client-${RUN}@clinic.test`;

let acc = 0;
let userId = 0;
let boxId = 0;
let plainBoxId = 0;
let mailboxId = 0;
let smtpId = 0;
const tickets = new Set<number>();

const mail = (patch: Partial<SupportMail>): SupportMail => ({
  imapAccountId: boxId, accountId: acc, teamId: null,
  messageId: `<${MARK}-${Math.random().toString(36).slice(2)}@clinic.test>`,
  fromName: 'Иван Клиентов', fromEmail: CLIENT, subject: 'Не печатает касса',
  text: 'Здравствуйте, касса не печатает чеки.', headers: new Map(), ...patch,
});

beforeAll(async () => {
  acc = await accountId();
  userId = await testActorId();
  const mailbox = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1, $2, $3, 'Поддержка') ON CONFLICT (account_id, email_address) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`, [acc, userId, `${MARK}@avateam.ru`])).rows[0].id;
  mailboxId = Number(mailbox);
  smtpId = (await pool.query(
    `INSERT INTO email_external_accounts (account_id,user_id,from_email,smtp_host)
     VALUES ($1,$2,$3,'smtp.test.invalid') RETURNING id`, [acc, userId, `help-${RUN}@company.test`])).rows[0].id;
  const box = async (support: boolean) => Number((await pool.query(
    `INSERT INTO email_imap_accounts (account_id, user_id, mailbox_id, imap_host, imap_user, imap_pass, support_line)
     VALUES ($1, $2, $3, 'imap.test.local', $4, '', $5) RETURNING id`,
    [acc, userId, mailbox, `${support ? 'help' : 'plain'}-${RUN}@company.test`, support])).rows[0].id);
  boxId = await box(true);
  await pool.query('UPDATE email_imap_accounts SET smtp_account_id=$2 WHERE id=$1', [boxId, smtpId]);
  plainBoxId = await box(false);
}, 60000);

afterAll(async () => {
  const ids = [...tickets];
  const contacts = ids.length ? (await pool.query(
    'SELECT DISTINCT contact_id AS id FROM records WHERE id = ANY($1::bigint[])', [ids])).rows.map((r) => r.id) : [];
  await pool.query('DELETE FROM email_messages WHERE imap_account_id = ANY($1::bigint[])', [[boxId, plainBoxId]]);
  if (ids.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [ids]);
  if (contacts.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [contacts]);
  await pool.query('DELETE FROM email_imap_accounts WHERE id = ANY($1::bigint[])', [[boxId, plainBoxId]]);
  await pool.query('DELETE FROM email_external_accounts WHERE id=$1', [smtpId]);
  await pool.query('DELETE FROM email_mailboxes WHERE email_address = $1', [`${MARK}@avateam.ru`]);
}, 60000);

describe('Ящик поддержки (живая база)', () => {
  let first = 0;
  let firstMessageId = '';

  it('письмо клиента — обращение по почте со сроком SLA и ящиком для ответа', SLOW, async () => {
    const m = mail({});
    firstMessageId = m.messageId;
    first = (await routeSupportEmail(m))!;
    tickets.add(first);
    const rec = (await pool.query(
      `SELECT r.data, r.sla_deadline_at, ot.key FROM records r JOIN object_types ot ON ot.id = r.object_type_id WHERE r.id = $1`,
      [first])).rows[0];
    expect(rec.key).toBe('ticket');
    expect(rec.data).toMatchObject({ channel: 'E-mail', channelKey: 'email' });
    expect(rec.sla_deadline_at).not.toBeNull();
    const action = (await pool.query(
      `SELECT channel, external_id, payload FROM record_actions WHERE record_id = $1 AND direction = 'in'`, [first])).rows[0];
    expect(action).toMatchObject({ channel: 'email', external_id: firstMessageId });
    expect(action.payload).toMatchObject({ via: String(boxId), subject: 'Не печатает касса' });
  });

  it('вложения письма — во вложения обращения и в сообщение ленты; лента ведёт к самому письму', SLOW, async () => {
    const mailId = Number((await pool.query(
      `INSERT INTO email_messages (account_id, mailbox_id, folder, direction, from_email, subject, body_text, imap_account_id)
       VALUES ($1, $2, 'inbox', 'in', $3, $4, 'Скриншот во вложении', $5) RETURNING id`,
      [acc, mailboxId, CLIENT, `Re: Не печатает касса [#${first}]`, boxId])).rows[0].id);
    await pool.query(
      `INSERT INTO email_attachments (message_id, filename, mime_type, size_bytes, storage_key, sha256, content_id)
       VALUES ($1, 'ошибка.png', 'image/png', 204800, $2, 'sha-a', NULL),
              ($1, 'logo.png', 'image/png', 2048, $3, 'sha-b', 'logo@sig')`,
      [mailId, `${MARK}/a`, `${MARK}/b`]);

    expect(await routeSupportEmail(mail({ subject: `Re: Не печатает касса [#${first}]`, mailId }))).toBe(first);

    const files = (await pool.query(
      `SELECT id, filename, storage_key FROM record_attachments WHERE record_id = $1 AND source = 'email' ORDER BY id`,
      [first])).rows;
    expect(files.map((f) => [f.filename, f.storage_key])).toEqual([['ошибка.png', `${MARK}/a`]]);
    const action = (await pool.query(
      `SELECT payload FROM record_actions WHERE record_id = $1 AND direction = 'in' ORDER BY id DESC LIMIT 1`, [first])).rows[0];
    expect(action.payload.messageId).toBe(mailId);
    expect(action.payload.files).toEqual([{ kind: 'file', name: 'ошибка.png', size: 204800, attachmentId: Number(files[0].id) }]);
  });

  it('ответ на наше письмо (In-Reply-To) и тег [#номер] в теме продолжают то же обращение', SLOW, async () => {
    expect(await routeSupportEmail(mail({ subject: 'Re: Не печатает касса', inReplyTo: firstMessageId }))).toBe(first);
    expect(await routeSupportEmail(mail({ subject: `Re: Не печатает касса [#${first}]` }))).toBe(first);
  });

  it('тег чужого обращения от постороннего — новое обращение, а не чужая переписка (аудит 16.10.2026)', SLOW, async () => {
    const stranger = await routeSupportEmail(mail({ subject: `Re: Не печатает касса [#${first}]`, fromEmail: `other-${RUN}@clinic.test` }));
    expect(stranger).not.toBe(first);
    expect(stranger).not.toBeNull();
  });

  it('автоответ и рассылка обращением не становятся', SLOW, async () => {
    expect(await routeSupportEmail(mail({ headers: new Map([['auto-submitted', 'auto-replied']]) }))).toBeNull();
    expect(await routeSupportEmail(mail({ fromEmail: 'mailer-daemon@mx.test' }))).toBeNull();
  });

  it('«Уведомления» и «Рассылки» — письмо в ящике, не обращение; но ответ в переписку — в обращение', SLOW, async () => {
    expect(await routeSupportEmail(mail({ fromEmail: `monitoring-${RUN}@uptime.test`, subject: 'Сайт недоступен',
      category: 'service' }))).toBeNull();
    expect(await routeSupportEmail(mail({ category: 'newsletter', subject: 'Дайджест недели' }))).toBeNull();
    expect(await routeSupportEmail(mail({ category: 'service', subject: `Re: Не печатает касса [#${first}]` })))
      .toBe(first);
  });

  // Жучок №216: реклама с «человеческого» адреса без List-Unsubscribe.
  const AD_TEXT = 'Предлагаю добавить сайт clinic-example.ru в самый большой городской онлайн-справочник компаний '
    + 'и организаций России. Добавление — 2500 руб. А вместе с этим поможем вывести ваш сайт в ТОП-10 Яндекс и Google.';
  const MAILING_TEXT = 'Уважаемые коллеги! Приглашаем вас стать участником отраслевого каталога медицинских '
    + 'организаций региона. Размещение карточки организации бесплатно, подробности по ссылке в письме.';

  async function storeInbound(fromEmail: string, subject: string, text: string): Promise<void> {
    await pool.query(
      `INSERT INTO email_messages (account_id, mailbox_id, folder, direction, from_email, to_addrs, cc_addrs, bcc_addrs,
                                   subject, body_text, is_read, message_id, imap_account_id)
       VALUES ($1, $2, 'inbox', 'in', $3, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $4, $5, false, $6, $7)`,
      [acc, mailboxId, fromEmail, subject, text, `<${MARK}-${Math.random().toString(36).slice(2)}@mailer.test>`, boxId]);
  }

  it('реклама по тексту — письмо в ящике, не обращение; правило почты отправителя важнее (жучок №216)', SLOW, async () => {
    expect(await routeSupportEmail(mail({ fromEmail: `kp-${RUN}@spravka.test`, subject: 'Предложение', text: AD_TEXT })))
      .toBeNull();
    const byRule = await routeSupportEmail(mail({ fromEmail: `partner-${RUN}@spravka.test`, subject: 'Предложение',
      text: AD_TEXT, category: 'personal', categoryByRule: true }));
    expect(byRule).not.toBeNull();
    tickets.add(byRule!);
  });

  it('третье одинаковое письмо с домена, которому мы не писали, — рассылка, не обращение (жучок №216)', SLOW, async () => {
    const domain = `catalog-${RUN}.test`;
    await storeInbound(`news@${domain}`, '[N1/10] Каталог организаций', MAILING_TEXT);
    await storeInbound(`kp@${domain}`, '[N2/11] Каталог организаций', MAILING_TEXT);
    expect(await routeSupportEmail(mail({ fromEmail: `kp@${domain}`, subject: '[N3/12] Каталог организаций',
      text: MAILING_TEXT }))).toBeNull();
    // Ответ в переписку повтором не считается.
    const reply = await routeSupportEmail(mail({ fromEmail: `kp@${domain}`, subject: 'Re: Каталог организаций',
      text: MAILING_TEXT }));
    expect(reply).not.toBeNull();
    tickets.add(reply!);
  });

  it('тот же текст в третий раз от домена, с которым переписываемся, — обращение', SLOW, async () => {
    const domain = `crb-${RUN}.test`;
    await storeInbound(`it@${domain}`, 'Каталог организаций', MAILING_TEXT);
    await storeInbound(`it@${domain}`, 'Каталог организаций', MAILING_TEXT);
    await pool.query(
      `INSERT INTO email_messages (account_id, mailbox_id, folder, direction, from_email, to_addrs, cc_addrs, bcc_addrs,
                                   subject, body_text, is_read, message_id, imap_account_id)
       VALUES ($1, $2, 'sent', 'out', $3, $4::jsonb, '[]'::jsonb, '[]'::jsonb, 'Re: каталог', 'Ответ', true, $5, $6)`,
      [acc, mailboxId, `help-${RUN}@company.test`, JSON.stringify([{ name: null, email: `glavvrach@${domain}` }]),
        `<${MARK}-out@company.test>`, boxId]);
    const ticket = await routeSupportEmail(mail({ fromEmail: `it@${domain}`, subject: 'Каталог организаций', text: MAILING_TEXT }));
    expect(ticket).not.toBeNull();
    tickets.add(ticket!);
  });

  /** Письмо в ящике и его разбор — как при приёме (imap-ingest): обращение находит своё письмо по Message-ID. */
  async function receive(fromEmail: string, subject: string, text: string, patch: Partial<SupportMail> = {}): Promise<number | null> {
    const messageId = `<${MARK}-${Math.random().toString(36).slice(2)}@mailer.test>`;
    await pool.query(
      `INSERT INTO email_messages (account_id, mailbox_id, folder, direction, from_email, to_addrs, cc_addrs, bcc_addrs,
                                   subject, body_text, is_read, message_id, imap_account_id)
       VALUES ($1, $2, 'inbox', 'in', $3, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $4, $5, false, $6, $7)`,
      [acc, mailboxId, fromEmail, subject, text, messageId, boxId]);
    const id = await routeSupportEmail(mail({ fromEmail, subject, text, messageId, ...patch }));
    if (id != null) tickets.add(id);
    return id;
  }

  async function spamState(id: number): Promise<{ key: string; active: boolean; spam: boolean; sla: string | null }> {
    return (await pool.query(
      `SELECT s.key, s.active, r.data ? '_closedAsSpam' AS spam, r.sla_deadline_at AS sla
         FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`, [id])).rows[0];
  }

  async function setStatusKey(id: number, key: string): Promise<void> {
    await pool.query(
      `UPDATE records r SET status_id = (SELECT n.id FROM statuses n JOIN object_types ot ON ot.status_set_id = n.status_set_id
                                          WHERE ot.id = r.object_type_id AND n.key = $2) WHERE r.id = $1`, [id, key]);
  }
  const reopen = (id: number) => setStatusKey(id, 'new');

  it('рекламная рассылка с нового поддомена и с новым текстом — не обращение (23.11.2026)', SLOW, async () => {
    const domain = `promo-${RUN}.test`;
    expect(await receive(`kp@s17.${domain}`, 'Сайт упал в поиске?',
      'Здравствуйте! Предлагаем поработать над улучшением репутации вашего сайта в поисковых системах.')).toBeNull();
    expect(await receive(`kp@smtp-04.${domain}`, 'Клиенты не находят сайт',
      'Проверил выдачу по основным запросам. Менеджер по работе с партнерами [Отписаться от коммерческого предложения]'))
      .toBeNull();
    expect(await receive(`kp@s3.${domain}`, 'Новинка', 'Обзоры и статьи о компании.',
      { html: '<a href="https://promo.example/unsubscribe/clinic">Отписаться</a>' })).toBeNull();
  });

  it('подвал со ссылкой отписки у того, кому мы писали, — обращение; у незнакомого — нет (GitLab #301)', SLOW, async () => {
    const domain = `footer-${RUN}.test`;
    const html = '<p>Добрый день, касса снова не печатает.</p><a href="https://mail-service.test/unsubscribe/x1">Отписаться</a>';
    expect(await receive(`buh@unknown-${domain}`, 'Касса', 'Добрый день, касса снова не печатает.', { html })).toBeNull();
    await pool.query(
      `INSERT INTO email_messages (account_id, mailbox_id, folder, direction, from_email, to_addrs, cc_addrs, bcc_addrs,
                                   subject, body_text, is_read, message_id, imap_account_id)
       VALUES ($1, $2, 'sent', 'out', $3, $4::jsonb, '[]'::jsonb, '[]'::jsonb, 'Касса', 'Проверьте драйвер', true, $5, $6)`,
      [acc, mailboxId, `help-${RUN}@company.test`, JSON.stringify([{ name: null, email: `buh@${domain}` }]),
        `<${MARK}-footer-out@company.test>`, boxId]);
    expect(await receive(`buh@${domain}`, 'Касса', 'Добрый день, касса снова не печатает.', { html })).not.toBeNull();
  });

  it('«Спам» закрывает обращение, и письма того же отправителя больше не обращения; открыли снова — снова обращения', SLOW, async () => {
    const domain = `expo-${RUN}.test`;
    const invite = await receive(`m.irina@${domain}`, 'Ваши продукты на выставке',
      'Здравствуйте! Приглашаю вашу компанию участвовать в выставке в качестве экспонента.');
    expect(invite).not.toBeNull();
    await pool.query(
      `INSERT INTO notifications (account_id, user_id, type, text, record_id) VALUES ($1, $2, 'ticket_new', 'Новое обращение', $3)`,
      [acc, userId, invite]);

    expect(await markTicketSpam(invite!, { userId, role: 'owner' }))
      .toEqual({ recordId: invite, alreadySpam: false, sender: domain });
    expect(await spamState(invite!)).toMatchObject({ key: 'closed', active: false, spam: true, sla: null });
    const note = (await pool.query(
      `SELECT text, author_id AS "authorId" FROM record_actions WHERE record_id = $1 AND type = 'system' AND payload->>'kind' = 'spam'`,
      [invite])).rows;
    expect(note).toEqual([{ text: `закрыто как спам: письма ${domain} больше не станут обращениями`, authorId: userId }]);
    expect((await pool.query(
      'SELECT count(*)::int AS n FROM notifications WHERE record_id = $1 AND read_at IS NULL', [invite])).rows[0].n).toBe(0);
    // Повтор ничего не меняет.
    expect(await markTicketSpam(invite!, { userId, role: 'owner' })).toMatchObject({ alreadySpam: true });
    // В журнале коммуникаций спама нет — ни в «Требуют ответа», ни по прямой ссылке.
    const owner = { userId, role: 'owner' as const, isStaff: true };
    const letterAction = Number((await pool.query(
      `SELECT id FROM record_actions WHERE record_id = $1 AND channel = 'email' AND direction = 'in'`, [invite])).rows[0].id);
    await expect(communicationQueueDetail(owner, letterAction)).rejects.toMatchObject({ status: 404 });

    // Другой адрес и поддомен того же отправителя, текст без признаков рекламы.
    expect(await receive(`sales@news.${domain}`, 'Осталось три места', 'Добрый день! На стенде осталось три места.')).toBeNull();
    // «Напоминание» со ссылкой на своё же письмо — тоже не обращение.
    const ownLetter = (await pool.query(
      `SELECT external_id AS id FROM record_actions WHERE record_id = $1 AND channel = 'email' AND direction = 'in'`, [invite])).rows[0].id;
    expect(await receive(`m.irina@${domain}`, 'Re: Ваши продукты на выставке', 'Напоминаю о предложении.',
      { inReplyTo: ownLetter })).toBeNull();

    await reopen(invite!);
    // Открыли снова — письмо снова в журнале и ждёт ответа.
    expect((await communicationQueueDetail(owner, letterAction)).entry.processing.status).toBe('needs_reply');
    const after = await receive(`m.irina@${domain}`, 'Счёт за участие', 'Добрый день! Когда пришлёте счёт за участие?');
    expect(after).not.toBeNull();
    // Отработали и закрыли обычным «Закрыто» — это уже не спам: отметку сняла база при открытии.
    await setStatusKey(invite!, 'closed');
    await setStatusKey(after!, 'closed');
    expect(await spamState(invite!)).toMatchObject({ key: 'closed', spam: false });
    expect(await receive(`m.irina@${domain}`, 'Ещё вопрос', 'Добрый день! Есть ли скидка для клиник?')).not.toBeNull();
  });

  it('«Спам» по одному сотруднику не глушит коллег с живым обращением', SLOW, async () => {
    const domain = `clinic-${RUN}.test`;
    const live = await receive(`glavvrach@${domain}`, 'Не формируется отчёт', 'Добрый день! Отчёт по койкам пустой.');
    const promo = await receive(`marketing@${domain}`, 'Наш новый центр', 'Приглашаем на открытие нашего нового центра.');
    expect(live).not.toBeNull();
    await markTicketSpam(promo!, { userId, role: 'owner' });
    expect(await receive(`glavvrach@${domain}`, 'Ещё про отчёт', 'И ещё: не выгружается в Excel.')).not.toBeNull();
  });

  it('ответ в переписку, закрытую как спам, — обращение, если мы потом сами написали отправителю', SLOW, async () => {
    const domain = `changed-mind-${RUN}.test`;
    const first = await receive(`sales@${domain}`, 'Предложение', 'Добрый день! Предлагаем сотрудничество.');
    await markTicketSpam(first!, { userId, role: 'owner' });
    const letter = (await pool.query(
      `SELECT external_id AS id FROM record_actions WHERE record_id = $1 AND channel = 'email' AND direction = 'in'`, [first])).rows[0].id;
    expect(await receive(`sales@${domain}`, 'Re: Предложение', 'Напоминаю.', { inReplyTo: letter })).toBeNull();
    await pool.query(
      `INSERT INTO email_messages (account_id, mailbox_id, folder, direction, from_email, to_addrs, cc_addrs, bcc_addrs,
                                   subject, body_text, is_read, message_id, imap_account_id)
       VALUES ($1, $2, 'sent', 'out', $3, $4::jsonb, '[]'::jsonb, '[]'::jsonb, 'Re: Предложение', 'Интересно', true, $5, $6)`,
      [acc, mailboxId, `help-${RUN}@company.test`, JSON.stringify([{ name: null, email: `sales@${domain}` }]),
        `<${MARK}-out-mind@company.test>`, boxId]);
    expect(await receive(`sales@${domain}`, 'Re: Предложение', 'Отлично, высылаю условия.', { inReplyTo: letter })).not.toBeNull();
  });

  it('спам с бесплатной почты запрещает адрес, а не всю почту gmail.com', SLOW, async () => {
    const spammer = `app-dev-${RUN}@gmail.com`;
    const offer = await receive(spammer, 'Collaboration', 'Hello! We build websites for companies like yours.');
    expect(offer).not.toBeNull();
    expect(await markTicketSpam(offer!, { userId, role: 'owner' })).toMatchObject({ sender: spammer });
    expect(await receive(spammer, 'Follow up', 'Hello again! Any news?')).toBeNull();
    expect(await receive(`doctor-${RUN}@gmail.com`, 'Не входит в кабинет', 'Здравствуйте! Не могу войти в кабинет.'))
      .not.toBeNull();
  });

  it('отправитель, которому мы писали сами, отметкой спама не блокируется', SLOW, async () => {
    const domain = `partner-${RUN}.test`;
    const first = await receive(`info@${domain}`, 'Предложение о партнёрстве', 'Добрый день! Предлагаем партнёрство.');
    await markTicketSpam(first!, { userId, role: 'owner' });
    await pool.query(
      `INSERT INTO email_messages (account_id, mailbox_id, folder, direction, from_email, to_addrs, cc_addrs, bcc_addrs,
                                   subject, body_text, is_read, message_id, imap_account_id)
       VALUES ($1, $2, 'sent', 'out', $3, $4::jsonb, '[]'::jsonb, '[]'::jsonb, 'Договор', 'Высылаем договор', true, $5, $6)`,
      [acc, mailboxId, `help-${RUN}@company.test`, JSON.stringify([{ name: null, email: `director@${domain}` }]),
        `<${MARK}-out-partner@company.test>`, boxId]);
    expect(await receive(`info@${domain}`, 'Договор подписан', 'Добрый день! Договор подписали.')).not.toBeNull();
  });

  it('отметить спамом можно только обращение', SLOW, async () => {
    const contact = (await pool.query('SELECT contact_id AS id FROM records WHERE id = $1', [first])).rows[0].id;
    await expect(markTicketSpam(Number(contact), { userId, role: 'owner' })).rejects.toMatchObject({ status: 400 });
    await expect(markTicketSpam(2_000_000_000, { userId, role: 'owner' })).rejects.toMatchObject({ status: 404 });
  });

  it('ответ из карточки — письмо в «Исходящие» ящика поддержки с тегом обращения', SLOW, async () => {
    const reply = await replyToClient(first, 'Перезагрузите кассу, пожалуйста.', userId);
    expect(reply.channel).toBe('email');
    const out = (await pool.query(
      `SELECT folder, subject, to_addrs, imap_account_id, body_text FROM email_messages
        WHERE imap_account_id = $1 AND direction = 'out' ORDER BY id DESC LIMIT 1`, [boxId])).rows[0];
    expect(out).toMatchObject({ folder: 'outbox', body_text: 'Перезагрузите кассу, пожалуйста.' });
    expect(Number(out.imap_account_id)).toBe(boxId);
    expect(out.subject).toMatch(new RegExp(`^Re: .*\\[#${first}\\]$`));
    expect(out.to_addrs).toEqual([{ name: null, email: CLIENT }]);
  });

  it('ответ письмом: в ленте — «в очереди», после ошибки отправки — «ошибка», и клиент снова «ждёт ответа»', SLOW, async () => {
    const delivery = async (actionId: number): Promise<string | null> => (await pool.query(
      `SELECT ${deliverySql('record_actions')} AS d FROM record_actions WHERE id = $1`, [actionId])).rows[0].d;
    const waiting = async (): Promise<boolean> => (await pool.query(
      `SELECT ${CLIENT_WAITING_EXISTS} AS w FROM records r WHERE r.id = $1`, [first])).rows[0].w;

    expect(await routeSupportEmail(mail({ subject: `Re: Не печатает касса [#${first}]`, text: 'Всё ещё не печатает' })))
      .toBe(first);
    expect(await waiting()).toBe(true);
    const reply = await replyToClient(first, 'Проверьте, пожалуйста, ещё раз.', userId);
    expect(reply.delivery).toBe('queued');
    const action = (await pool.query('SELECT payload FROM record_actions WHERE id = $1', [reply.id])).rows[0];
    const mailId = Number(action.payload.messageId);
    expect(mailId).toBeGreaterThan(0);
    expect(action.payload.subject).toMatch(new RegExp(`\\[#${first}\\]$`));
    expect(await delivery(reply.id)).toBe('queued');
    expect(await waiting()).toBe(false);

    await pool.query(`UPDATE email_messages SET send_error = 'SMTP 535', send_attempts = 1 WHERE id = $1`, [mailId]);
    expect(await delivery(reply.id)).toBe('failed');
    expect(await waiting()).toBe(true);

    await pool.query(
      `UPDATE email_messages SET folder = 'sent', sent_at = now(), send_error = NULL WHERE id = $1`, [mailId]);
    expect(await delivery(reply.id)).toBe('sent');
    expect(await waiting()).toBe(false);
  });

  it('ящик сняли с поддержки — ответить письмом не с чего, понятный отказ', SLOW, async () => {
    await pool.query('UPDATE email_imap_accounts SET support_line = false WHERE id = $1', [boxId]);
    try {
      await expect(replyToClient(first, 'Ещё вопрос', userId)).rejects.toMatchObject({ status: 422 });
    } finally {
      await pool.query('UPDATE email_imap_accounts SET support_line = true WHERE id = $1', [boxId]);
    }
  });
});

describe('Очередь ответа', () => {
  it('сбой переноса файла откатывает письмо и обращение, повтор UID завершает их один раз', SLOW, async () => {
    const box = await syncRowById(boxId);
    if (!box) throw new Error('test mailbox missing');
    const message = mail({ fromEmail: 'file-' + CLIENT });
    const parsed = await simpleParser([
      'From: ' + message.fromEmail, 'Message-ID: ' + message.messageId,
      'Subject: ' + MARK, 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=example',
      '', '--example', 'Content-Type: text/plain', '', 'Help with invoice',
      '--example', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename=test.txt',
      '', 'Test content', '--example--', '',
    ].join('\r\n'));
    const receive = () => insertInbound(box, mailboxId, parsed, 123);
    const actions = async () => (await pool.query(
      "SELECT id, record_id, payload FROM record_actions WHERE channel='email' AND external_id=$1",
      [message.messageId])).rows;
    const fail = vi.spyOn(mailFiles, 'attachMailFiles').mockRejectedValueOnce(new Error('copy failed'));
    try {
      await expect(receive()).rejects.toThrow('copy failed');
    } finally {
      fail.mockRestore();
    }
    expect(await actions()).toHaveLength(0);
    expect((await pool.query('SELECT id FROM email_messages WHERE mailbox_id=$1 AND message_id=$2',
      [mailboxId, message.messageId])).rowCount).toBe(0);
    expect(await receive()).toBe('inserted');
    expect(await receive()).toBe('duplicate');
    const rows = await actions();
    expect(rows).toHaveLength(1);
    tickets.add(Number(rows[0].record_id));
    expect(rows[0].payload.files).toMatchObject([{ name: 'test.txt' }]);
  });

  it('сохраняет цепочку входящего письма и отправляет лишь одно письмо при гонке повтора', SLOW, async () => {
    const message = mail({ fromEmail: 'thread-' + CLIENT, subject: 'Помощь ' + MARK });
    const root = '<root-' + MARK + '@clinic.test>';
    const mailId = Number((await pool.query(
      `INSERT INTO email_messages (account_id,mailbox_id,folder,direction,from_email,subject,body_text,imap_account_id,message_id,thread_id)
       VALUES ($1,$2,'inbox','in',$3,$4,'Ошибка',$5,$6,$7) RETURNING id`,
      [acc,mailboxId,message.fromEmail,message.subject,boxId,message.messageId,root])).rows[0].id);
    const ticket = await routeSupportEmail({ ...message, mailId });
    expect(ticket).toBeTruthy();
    if (!ticket) return;
    tickets.add(ticket);
    // Ошибка INSERT действия (несуществующий автор) откатывает и письмо.
    const failed = MARK + '-rollback';
    await expect(replyToClient(ticket, failed, -1, randomUUID())).rejects.toMatchObject({ code: '23503' });
    expect((await pool.query(
      'SELECT id FROM email_messages WHERE imap_account_id=$1 AND body_text=$2', [boxId,failed])).rowCount).toBe(0);
    const key = randomUUID();
    const [a,b] = await Promise.all([
      replyToClient(ticket, MARK, userId, key), replyToClient(ticket, MARK, userId, key),
    ]);
    expect(a.id).toBe(b.id);
    const rows = (await pool.query(
      `SELECT in_reply_to,thread_id FROM email_messages WHERE imap_account_id=$1 AND folder='outbox' AND body_text=$2`,
      [boxId,MARK])).rows;
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].in_reply_to)).toBe(mailId);
    expect(rows[0].thread_id).toBe(root);
    await expect(replyToClient(ticket, 'Другое', userId, key)).rejects.toMatchObject({status:409});
    const original = Number((await pool.query(
      "SELECT id FROM record_actions WHERE record_id=$1 AND direction='in' ORDER BY id DESC LIMIT 1", [ticket])).rows[0].id);
    await pool.query(
      `INSERT INTO record_actions (record_id,type,direction,channel,external_id,text)
       VALUES ($1,'message','in','telegram','example','Новое сообщение')`, [ticket]);
    await expect(replyToClient(ticket, MARK, userId, key, original)).resolves.toMatchObject({ id: a.id, channel: 'email' });
    await expect(replyToClient(ticket, MARK, userId, randomUUID(), original)).rejects.toMatchObject({ status: 409 });
    await expect(replyToClient(ticket, MARK, userId, randomUUID())).rejects.toMatchObject({ status: 409 });
    await expect(replyToClient(ticket, MARK, userId, undefined, original)).rejects.toMatchObject({ status: 409 });
  });

  it('карточка и список проверяют входящее письмо и ящик линии без раскрытия его адреса', SLOW, async () => {
    const viewer = { userId, role: 'owner' as const, isStaff: true };
    const id = (await routeSupportEmail(mail({ fromEmail: 'access-' + CLIENT })))!;
    tickets.add(id);
    const access = async () => {
      const record = await getRecord(id, viewer);
      const list = await listRecords('ticket', viewer, { limit: 50 });
      expect(list.find(r => r.id === id)?.ticketReply).toEqual(record.ticketReply);
      return record.ticketReply;
    };
    expect(await access()).toEqual({ channel: 'email', sourceActionId: expect.any(Number), reason: null });
    await pool.query(`UPDATE record_actions SET payload=payload-'via' WHERE record_id=$1 AND direction='in'`, [id]);
    expect(await access()).toEqual({ channel: null, reason: expect.stringContaining('ящика линии') });
    await pool.query(`UPDATE record_actions SET payload=payload||jsonb_build_object('via',$2::text)
      WHERE record_id=$1 AND direction='in'`, [id, String(plainBoxId)]);
    expect(await access()).toEqual({ channel: null, reason: expect.stringContaining('ящика линии') });
  });

  it('не предлагает и не ставит ответ в очередь без отправителя или с пустым хостом', SLOW, async () => {
    const id = (await routeSupportEmail(mail({ fromEmail: 'sender-' + CLIENT })))!;
    tickets.add(id);
    const viewer = { userId, role: 'owner' as const, isStaff: true };
    const check = async () => {
      expect((await getRecord(id, viewer)).ticketReply).toEqual({ channel: null, reason: expect.stringContaining('ящика линии') });
      await expect(replyToClient(id, MARK + '-disabled', userId, randomUUID())).rejects.toMatchObject({ status: 422 });
    };
    try {
      await pool.query('UPDATE email_imap_accounts SET smtp_account_id=NULL WHERE id=$1', [boxId]);
      await check();
      await pool.query('UPDATE email_imap_accounts SET smtp_account_id=$2 WHERE id=$1', [boxId, smtpId]);
      await pool.query("UPDATE email_external_accounts SET smtp_host=' ' WHERE id=$1", [smtpId]);
      await check();
      expect((await pool.query(
        'SELECT id FROM email_messages WHERE imap_account_id=$1 AND body_text=$2', [boxId, MARK + '-disabled'])).rows).toHaveLength(0);
    } finally {
      await pool.query("UPDATE email_external_accounts SET smtp_host='smtp.test.invalid' WHERE id=$1", [smtpId]);
      await pool.query('UPDATE email_imap_accounts SET smtp_account_id=$2 WHERE id=$1', [boxId, smtpId]);
    }
  });

  it('линия Microsoft Graph с привязанным отправителем принимает письмо без обращения к сети', SLOW, async () => {
    const id = (await routeSupportEmail(mail({ fromEmail: 'graph-' + CLIENT })))!;
    tickets.add(id);
    try {
      await pool.query("UPDATE email_imap_accounts SET auth_type='oauth',oauth_provider='microsoft' WHERE id=$1", [boxId]);
      expect((await getRecord(id, { userId, role: 'owner', isStaff: true })).ticketReply.channel).toBe('email');
      expect(await replyToClient(id, MARK + '-graph', userId, randomUUID())).toMatchObject({ delivery: 'queued' });
    } finally {
      await pool.query('UPDATE email_imap_accounts SET auth_type=DEFAULT,oauth_provider=NULL WHERE id=$1', [boxId]);
    }
  });

  it('ошибка подготовки действия workflow откатывает поставленное в очередь письмо', SLOW,
    async () => runWithAccount(acc, async () => {
      const recordId = (await routeSupportEmail(mail({ fromEmail: 'step-' + CLIENT })))!;
      tickets.add(recordId);
      const text = MARK + '-step';
      const ruleId = (await pool.query(
        'INSERT INTO workflows(account_id,name,active) VALUES ($1,$2,false) RETURNING id', [acc, MARK],
      )).rows[0].id;
      const run = () => executeWorkflow({
        id: ruleId, name: MARK, active: true, createdAt: new Date().toISOString(), createdBy: userId,
        trigger: { type: 'record_event', event: 'updated', objectTypeKey: 'ticket' },
        steps: [{ id: 'reply', type: 'channel_reply', config: { text } }],
      }, { accountId: acc, recordId, triggerEvent: {}, actorId: null });
      const queued = async () => (await pool.query(
        "SELECT id FROM email_messages WHERE imap_account_id=$1 AND folder='outbox' AND body_text=$2", [boxId, text],
      )).rowCount;
      const payload = vi.spyOn(replies, 'deliveryPayload').mockImplementationOnce(() => { throw new Error('action failed'); });
      try {
        expect((await run()).status).toBe('failed');
        expect(payload).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mail: expect.anything() }));
        expect(await queued()).toBe(0);
        expect((await run()).status).toBe('success');
        expect(await queued()).toBe(1);
      } finally {
        payload.mockRestore();
        await pool.query('DELETE FROM workflows WHERE account_id=$1 AND id=$2', [acc, ruleId]);
      }
    }));

  it('воркер не диспатчит вебхуки до чтения правил и продолжает остальные правила при сбое шага', SLOW,
    async () => runWithAccount(acc, async () => {
      const id = (await routeSupportEmail(mail({ fromEmail: 'worker-' + CLIENT })))!;
      tickets.add(id);
      const event = { account_id: acc, event_id: String(id), aggregate_type: 'record', aggregate_id: id,
        type: 'record.updated', payload: { objectTypeKey: 'ticket' } };
      await pool.query('UPDATE records SET author_id=$2 WHERE id=$1', [id, userId]);
      const workflows = vi.spyOn(rules, 'listActiveWorkflows').mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
      const dispatch = vi.spyOn(deliveries, 'dispatchEvent').mockResolvedValue(undefined);
      try {
        await expect(tx(client => handleEvent(client, event))).rejects.toThrow('offline');
        expect(dispatch).not.toHaveBeenCalled();
        const ruleFailId = (await pool.query(
          "INSERT INTO workflows(account_id,name,active) VALUES ($1,$2,false) RETURNING id", [acc, MARK + '-fail'],
        )).rows[0].id;
        const ruleOkId = (await pool.query(
          "INSERT INTO workflows(account_id,name,active) VALUES ($1,$2,false) RETURNING id", [acc, MARK],
        )).rows[0].id;
        workflows.mockResolvedValueOnce([{
          id: ruleFailId, name: MARK + '-fail', active: true, createdAt: new Date().toISOString(), createdBy: userId,
          trigger: { type: 'record_event', event: 'updated', objectTypeKey: 'ticket' },
          steps: [{ id: 'broken', type: 'set_field', config: {} }],
        }, {
          id: ruleOkId, name: MARK, active: true, createdAt: new Date().toISOString(), createdBy: userId,
          trigger: { type: 'record_event', event: 'updated', objectTypeKey: 'ticket' },
          steps: [{ id: 'later', type: 'add_comment', config: { text: MARK + '-later' } }],
        }]);
        // false означает ручную сверку (dead). Второе правило должно отработать.
        await expect(tx(client => handleEvent(client, event))).resolves.toBe(false);
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect((await pool.query("SELECT id FROM record_actions WHERE record_id=$1 AND type='comment' AND text=$2",
          [id, MARK + '-later'])).rowCount).toBe(1);
      } finally {
        workflows.mockRestore();
        dispatch.mockRestore();
        await pool.query('DELETE FROM workflows WHERE account_id=$1 AND name LIKE $2', [acc, MARK + '%']);
      }
    }));
});
