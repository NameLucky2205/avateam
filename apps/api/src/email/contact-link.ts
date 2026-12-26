// Связывание письма с контактом: письмо должно быть видно не только в почте, но
// и в истории того, с кем переписка.
//
// Пока связи нет, письмо живёт только в разделе «Почта»: открыв карточку
// контрагента, человек не видит, что ему вчера писали. Мессенджеры так уже
// умеют (channels/inbound.ts), почта — нет.
//
// Связываем ТОЛЬКО по точному совпадению адреса. Совпадение по домену выглядит
// заманчиво, но приводит к чужим письмам в карточке: с одного домена пишут и
// клиент, и его бухгалтерия, и рассылка сервиса.

import { pool, runWithAccount } from '../db.js';
import { contactEmailMatchSql } from './contact-address.js';
import { parseSignature } from './signature-parse.js';
import { runWithPermissionRole } from '../permission-context.js';
import { can } from '../permissions.js';
import { recordReadScopeSql, rightsOfViewer, type Viewer } from '../records.js';
import { autoLinkMail } from '../crm/communication-links.js';

/** Адрес в сравнимом виде: регистр и пробелы значения не имеют. */
export function normalizeAddress(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

/**
 * Адрес выглядит служебным — на такие письма карточку контакта заводить и
 * связывать бессмысленно: за ними нет человека, который ответит.
 */
export function isNoReplyAddress(raw: string | null | undefined): boolean {
  const a = normalizeAddress(raw);
  if (!a) return true;
  const local = a.split('@')[0] ?? '';
  return /^(no-?reply|do-?not-?reply|noreply|mailer-daemon|postmaster|bounce|notifications?)([.+-]|$)/.test(local);
}

/** Найти запись-контакт по точному адресу. Null — такого контакта нет. */
export async function findContactByEmail(accountId: number, email: string): Promise<number | null> {
  const address = normalizeAddress(email);
  if (!address) return null;

  const rows = (await runWithAccount(accountId, () => pool.query(
    `SELECT r.id FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.account_id = $1 AND ot.key IN ('contact','counterparty') AND r.deleted_at IS NULL
        AND ${contactEmailMatchSql('$2')}
      ORDER BY r.id
      LIMIT 2`,
    [accountId, address]
  ))).rows as {id:number}[];

  return rows.length === 1 ? Number(rows[0]!.id) : null;
}

/**
 * Записать письмо в историю контакта.
 *
 * Повторный вызов ничего не дублирует: письмо в ленте узнаётся по своему номеру
 * в payload. Это важно, потому что связывание вызывается и при приёме письма, и
 * при разовом проходе по накопленной почте.
 *
 * Уведомления НЕ шлём: письмо уже пришло человеку в ящик, и второе оповещение
 * о том же самом — шум.
 */
export async function appendMailToContactFeed(
  contactId: number, messageId: number,
  msg: { subject: string; text: string; fromName: string | null; fromEmail: string; direction: 'in' | 'out' },
): Promise<boolean> {
  const payload = {
    messageId,
    subject: msg.subject,
    from: { name: msg.fromName, email: msg.fromEmail },
  };

  const res = await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, direction, channel, text, payload)
     SELECT $1, NULL, 'email', $2, 'email', $3, $4::jsonb
      WHERE NOT EXISTS (
        SELECT 1 FROM record_actions
         WHERE record_id = $1 AND type = 'email' AND payload->>'messageId' = $5
      )`,
    [contactId, msg.direction, msg.text.slice(0, 20000), JSON.stringify(payload), String(messageId)]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Дописать в карточку контакта факты из подписи письма.
 *
 * Заполняем ТОЛЬКО пустые поля: введённое человеком вручную всегда точнее того,
 * что удалось вычитать из письма, и затирать его нельзя. Возвращает названия
 * заполненных полей — их видно в журнале, когда данные вызывают вопросы.
 */
export async function enrichContactFromEmail(
  contactId: number, bodyText: string | null,
): Promise<string[]> {
  const facts = parseSignature(bodyText);
  if (!facts.phone && !facts.organization) return [];

  const filled: string[] = [];

  // Одним запросом на поле: COALESCE не годится — пустая строка это тоже «пусто»,
  // а условие в WHERE заодно защищает от гонки с ручной правкой карточки.
  if (facts.phone) {
    // Рядом — метка происхождения: подпись письма никто не проверял (её пишет
    // и подделавший адрес отправитель), поэтому по такому номеру клиента из
    // мессенджера к контакту не привязываем (channels/inbound.ts, findContact).
    // Исправит сотрудник номер — значения разойдутся, и номер станет доверенным.
    const res = await pool.query(
      `UPDATE records SET data = jsonb_set(jsonb_set(data, '{phone}', to_jsonb($2::text)), '{_phoneFromSignature}', to_jsonb($2::text))
        WHERE id = $1 AND COALESCE(NULLIF(data->>'phone', ''), NULL) IS NULL`,
      [contactId, facts.phone]
    );
    if ((res.rowCount ?? 0) > 0) filled.push('телефон');
  }

  if (facts.organization) {
    const res = await pool.query(
      `UPDATE records SET data = jsonb_set(data, '{organization}', to_jsonb($2::text))
        WHERE id = $1 AND COALESCE(NULLIF(data->>'organization', ''), NULL) IS NULL`,
      [contactId, facts.organization]
    );
    if ((res.rowCount ?? 0) > 0) filled.push('организация');
  }

  return filled;
}

/**
 * Связать письмо с контактом: проставить contact_id и добавить письмо в историю
 * контакта. Возвращает id контакта либо null, если связывать не с кем.
 */
export async function linkMessageToContact(
  accountId: number, messageId: number,
  msg: { subject: string; text: string; fromName: string | null; fromEmail: string; direction: 'in' | 'out' },
): Promise<number | null> {
  return runWithAccount(accountId, async () => {
    if (isNoReplyAddress(msg.fromEmail)) return null;

    const contactId = await findContactByEmail(accountId, msg.fromEmail);
    if (contactId == null) return null;

    const linked = await pool.query(
      'UPDATE email_messages SET contact_id = $2 WHERE id = $1 AND (contact_id IS NULL OR contact_id=$2) AND account_id=$3 RETURNING id',
      [messageId, contactId, accountId]
    );
    if (!linked.rowCount) return null;
    await appendMailToContactFeed(contactId, messageId, msg);

    // Входящее письмо — источник сведений о собеседнике. У исходящего подпись наша,
    // и переносить её в карточку клиента нельзя.
    if (msg.direction === 'in') await enrichContactFromEmail(contactId, msg.text);
    await linkMessageToDeal(accountId, messageId, contactId, msg);
    await autoLinkMail(accountId, messageId, contactId);

    return contactId;
  });
}

/**
 * Связать НАШЕ письмо (из «Отправленных» сервера) с контактом — по адресам
 * получателей: первый адрес, за которым ровно один контакт. Подпись в таком
 * письме наша, поэтому карточку клиента из неё не дополняем (#60721).
 */
export async function linkOutgoingMessageToContact(
  accountId: number, messageId: number, recipients: readonly string[],
  msg: { subject: string; text: string; fromName: string | null; fromEmail: string },
): Promise<number | null> {
  return runWithAccount(accountId, async () => {
    const own = normalizeAddress(msg.fromEmail);
    for (const address of new Set(recipients.map(normalizeAddress))) {
      if (address === own || isNoReplyAddress(address)) continue;
      const contactId = await findContactByEmail(accountId, address);
      if (contactId == null) continue;
      const linked = await pool.query(
        'UPDATE email_messages SET contact_id = $2 WHERE id = $1 AND contact_id IS NULL AND account_id = $3 RETURNING id',
        [messageId, contactId, accountId]
      );
      if (!linked.rowCount) return null;
      await appendMailToContactFeed(contactId, messageId, { ...msg, direction: 'out' });
      await linkMessageToDeal(accountId, messageId, contactId, { ...msg, direction: 'out' });
      await autoLinkMail(accountId, messageId, contactId);
      return contactId;
    }
    return null;
  });
}

/**
 * Связать письмо с клиентом записи (обращения), если у письма контакта нет.
 *
 * Письмо в ящик поддержки от нового клиента: связывание по адресу проходит
 * ДО того, как конвейер обращений заведёт контакт, — и письмо оставалось
 * ничьим, в карточке клиента его не было (аудит почты 16.10.2026, M1).
 * Обращение уже знает своего клиента — берём его.
 */
export async function linkMessageToRecordContact(
  accountId: number, messageId: number, recordId: number,
  msg: { subject: string; text: string; fromName: string | null; fromEmail: string; direction: 'in' | 'out' },
): Promise<number | null> {
  return runWithAccount(accountId, async () => {
    const record = (await pool.query(
      'SELECT contact_id AS "contactId" FROM records WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL',
      [recordId, accountId]
    )).rows[0] as { contactId: number | null } | undefined;
    const contactId = record?.contactId == null ? null : Number(record.contactId);
    if (contactId == null) return null;

    const linked = await pool.query(
      'UPDATE email_messages SET contact_id = $2 WHERE id = $1 AND contact_id IS NULL AND account_id = $3 RETURNING id',
      [messageId, contactId, accountId]
    );
    if (!linked.rowCount) return null;
    await appendMailToContactFeed(contactId, messageId, msg);
    await linkMessageToDeal(accountId, messageId, contactId, msg);
    await autoLinkMail(accountId, messageId, contactId);
    return contactId;
  });
}

/**
 * Продолжение уже привязанной ветки — в ту же сделку; новая ветка — только
 * в единственную открытую сделку клиента. При неоднозначности не угадываем.
 * Права проверяются от владельца ящика, а не от привилегий фонового воркера.
 */
export async function linkMessageToDeal(
  account: number, messageId: number, contactId: number,
  msg: { subject: string; text: string; fromName: string | null; fromEmail: string; direction: 'in' | 'out' },
): Promise<number | null> {
  const owner = (await pool.query<{ userId: number; role: Viewer['role']; isStaff: boolean }>(
    `SELECT u.id AS "userId",u.role,u.is_staff AS "isStaff" FROM email_messages m
       JOIN email_mailboxes mb ON mb.id=m.mailbox_id AND mb.account_id=m.account_id
       JOIN users u ON u.id=mb.user_id AND u.account_id=m.account_id
      WHERE m.id=$1 AND m.account_id=$2 AND u.status='active' AND u.is_staff`, [messageId, account],
  )).rows[0];
  if (!owner) return null;
  return runWithPermissionRole(owner.userId, async () => {
    if (!await can('deal', owner.role, 'edit')) return null;
    const params: unknown[] = [account, messageId];
    const visible = recordReadScopeSql(owner, params);
    const threadDeals = (await pool.query<{ id: number }>(
      `SELECT DISTINCT r.id FROM records r JOIN object_types ot ON ot.id=r.object_type_id
         JOIN record_actions action ON action.record_id=r.id
         JOIN email_messages previous ON previous.id=CASE WHEN action.payload->>'messageId' ~ '^[0-9]+$' THEN (action.payload->>'messageId')::bigint END
         JOIN email_messages message ON message.id=$2 AND message.account_id=$1
        WHERE r.account_id=$1 AND r.deleted_at IS NULL AND ot.key='deal'
          AND previous.account_id=$1 AND previous.mailbox_id=message.mailbox_id
          AND message.thread_id IS NOT NULL AND previous.thread_id=message.thread_id ${visible}
        ORDER BY r.id LIMIT 2`, params,
    )).rows;
    if (threadDeals.length > 1) return null;
    let dealId = threadDeals[0]?.id ?? null;
    if (dealId === null) {
      const candidatesParams: unknown[] = [account, contactId];
      const candidates = (await pool.query<{ id: number }>(
        `SELECT DISTINCT r.id FROM records r JOIN object_types ot ON ot.id=r.object_type_id
           JOIN records contact ON contact.id=$2 AND contact.account_id=$1 AND contact.deleted_at IS NULL
           LEFT JOIN statuses status ON status.id=r.status_id
          WHERE r.account_id=$1 AND r.deleted_at IS NULL AND ot.key='deal' AND COALESCE(status.active,true)
            AND (r.contact_id=contact.id OR r.counterparty_id=contact.id OR r.counterparty_id=contact.counterparty_id)
            ${recordReadScopeSql(owner, candidatesParams)} ORDER BY r.id LIMIT 2`, candidatesParams,
      )).rows;
      if (candidates.length !== 1) return null;
      dealId = candidates[0]!.id;
    }
    if (!(await rightsOfViewer(dealId, owner))?.edit) return null;
    await appendMailToContactFeed(dealId, messageId, msg);
    return dealId;
  });
}
