import type pg from 'pg';
import { rememberNextStep } from './next-steps.js';
import { zonedParts, zonedTimeToInstant, t } from '@avateam/shared';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { createRecord, recordVisibleTo, type Viewer } from '../records.js';
import { attachMailFiles } from './attach-mail-files.js';
import { runConversion, type ConfirmConversion } from './conversion-request.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import { can } from '../permissions.js';
import { sectionAllowed, sectionsOfUser } from '../sections.js';
import { assertDealRules } from '../crm/deal-rules.js';
import type { Role } from '../auth/sessions.js';
import { userTimezone } from '../user-timezone.js';
import { findOrCreateContact, ingestInTransaction, resolveObjectType } from '../channels/inbound.js';
import { getMessage, type MailViewer } from './model.js';

/**
 * Конвертация письма в задачу, сделку или договор (CRM-привязка).
 *
 * Семантика: входящее письмо → клиент (контакт-персона) + опц. организация
 * (запись справочника контрагентов, у человека — «Работает у») + новая запись
 * задачи/сделки/договора: контрагент — организация, а без неё человек; человек —
 * в contact_id. Тело письма попадает в ленту записи, вложения копируются в
 * record_attachments, само письмо привязывается к контакту (contact_id).
 */

// ─── Контракт ─────────────────────────────────────────────────────────────────

export type ConvertTarget = 'task' | 'dev_task' | 'lead' | 'deal' | 'contract' | 'ticket';
export type ConvertRecordTypeKey = Exclude<ConvertTarget, 'dev_task'>;

export interface ConvertInput {
  /** Одна команда создания. Новый ключ позволяет создать следующую карточку из того же письма. */
  requestKey?: string;
  target: ConvertTarget;
  title: string;
  contactName: string;
  contactEmail?: string;
  /** false — запись без контакта (по умолчанию контакт находят или заводят). */
  withContact?: boolean;
  companyName?: string | null;
  amount?: number | null;
  /** Обязательное следующее действие для новой сделки. */
  nextAction?: string;
  number?: string | null;
  copyAttachments?: boolean;
  assigneeIds?: number[];      // для задачи: кто исполнитель (для dev_task опционально)
  dueAt?: string;              // для задачи: срок (для dev_task опционально)
  projectId?: number | null;   // опциональный проект для dev_task / task
  /** Задача — «следующий шаг» по письму: у переписки появится отметка «ждёт» (#177). */
  nextStep?: boolean;
}

export interface ConvertResult {
  recordId: number;
  objectTypeKey: ConvertRecordTypeKey;
  title: string;
  contactId: number | null;
  companyId: number | null;
  attachmentsCopied: number;
  /** false — письмо добавлено в уже открытое обращение. */
  created?: boolean;
}

// ─── Константы ──────────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEAL_SOURCE = 'Письмо';
const FALLBACK_TITLE = '(без темы)';

// ─── Организация (справочник контрагентов) ──────────────────────────────────────
//
// Было: юрлицо заводилось контактом с data.kind='Компания' — в справочнике
// контрагентов его не было, договоры и SLA его не видели. Стало: организация —
// запись типа «Контрагент», человек ссылается на неё через counterparty_id.

/** Тип «Контрагент» аккаунта. */
async function counterpartyTypeId(client: pg.PoolClient, acc: number): Promise<number> {
  const row = (await client.query(
    `SELECT id FROM object_types WHERE account_id=$1 AND key='counterparty' LIMIT 1`, [acc]
  )).rows[0] as { id: number } | undefined;
  if (!row) throw Object.assign(new Error('Тип «Контрагент» не найден'), { status: 500 });
  return Number(row.id);
}

/** Найти организацию по названию (без регистра) среди неудалённых контрагентов. */
async function findCompany(client: pg.PoolClient, acc: number, typeId: number, companyName: string): Promise<number | null> {
  const row = (await client.query(
    `SELECT id FROM records
      WHERE account_id=$1 AND object_type_id=$2 AND deleted_at IS NULL AND lower(btrim(title)) = lower($3)
      ORDER BY id LIMIT 1`,
    [acc, typeId, companyName]
  )).rows[0] as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

/** Создать организацию в справочнике контрагентов. */
async function createCompany(client: pg.PoolClient, acc: number, typeId: number, companyName: string, authorId: number): Promise<number> {
  const row = (await client.query(
    `INSERT INTO records (account_id, object_type_id, status_id, title, data, team_id, author_id)
     VALUES ($1,$2,NULL,$3,'{}'::jsonb,(SELECT id FROM teams WHERE account_id=$1 AND is_default LIMIT 1),$4)
     RETURNING id`,
    [acc, typeId, companyName, authorId]
  )).rows[0] as { id: number } | undefined;
  if (!row) throw Object.assign(new Error('Не удалось создать организацию'), { status: 500 });
  return Number(row.id);
}

/** Человеку без организации — «Работает у»; уже работающего где-то не трогаем. */
async function linkPersonToCompany(client: pg.PoolClient, personId: number, companyId: number): Promise<void> {
  await client.query(
    'UPDATE records SET counterparty_id=$2 WHERE id=$1 AND counterparty_id IS NULL', [personId, companyId]
  );
}

// ─── Тело письма в ленту записи ──────────────────────────────────────────────────

/** Добавить тело письма в ленту записи (системный комментарий). */
async function appendEmailBody(
  client: pg.PoolClient,
  recordId: number,
  actorId: number,
  subject: string,
  bodyText: string,
  messageId: number
): Promise<number> {
  const header = `Создано из письма «${subject}».`;
  const text = bodyText.trim() ? `${header}\n\n${bodyText}` : header;
  const action = await client.query<{ id: number }>(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1,$2,'comment',$3,$4) RETURNING id`,
    [recordId, actorId, text, JSON.stringify({ by: 'system', source: 'email', messageId })]
  );
  return Number(action.rows[0]!.id);
}

// ─── Публичный API ────────────────────────────────────────────────────────────

/**
 * Конвертирует письмо своего ящика в сделку/договор.
 * 1) контакт-персона (найти/создать), 2) опц. юрлицо (найти/создать) + связь,
 * 3) запись сделки/договора (createRecord, контакт = контрагент),
 * 4) тело письма в ленту, 5) вложения, 6) привязка письма к контакту.
 */
/**
 * Срок по умолчанию для задачи из письма — завтра, 18:00 по времени человека.
 *
 * Было (аудит 16.10.2026, L10): «18:00 по времени сервера», а сервер живёт в
 * UTC — у сотрудника во Владивостоке срок вставал на 04:00 послезавтра.
 */
export function defaultDueAt(timeZone: string, now: Date = new Date()): string {
  const today = zonedParts(now, timeZone);
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  return zonedTimeToInstant(
    timeZone, tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), 18,
  ).toISOString();
}

function forbidden(message: string): Error {
  return Object.assign(new Error(message), { status: 403 });
}

const TARGET_NAMES: Record<ConvertTarget, string> = {
  task: 'задачи', dev_task: 'задачи разработки', lead: 'лиды', deal: 'сделки', contract: 'договоры', ticket: 'обращения',
};

/**
 * Права на всё, что конвертация может создать, — ДО первой записи в базу.
 *
 * Было (аудит 16.10.2026, M5): маршрут создавал задачу, сделку, договор или
 * обращение без проверки can(тип, роль, 'create'), а контакт и организацию —
 * прямым INSERT. Роль без права создавать сделки создавала их из почты.
 */
async function assertCanConvert(role: Role, userId: number, target: ConvertTarget): Promise<void> {
  if (target === 'dev_task') {
    if (!sectionAllowed(await sectionsOfUser(userId), 'dev')) {
      throw forbidden('Нет доступа к разделу «Разработка»');
    }
    if (!(await can('task', role, 'create'))) {
      throw forbidden(t('Недостаточно прав: создавать {v0} вам нельзя', { v0: TARGET_NAMES[target] }));
    }
    return;
  }
  if (!(await can(target, role, 'create'))) {
    throw forbidden(t('Недостаточно прав: создавать {v0} вам нельзя', { v0: TARGET_NAMES[target] }));
  }
}

/** Живой контакт с этим адресом (как его ищет findOrCreateContact). */
async function existingContactId(client: pg.PoolClient, acc: number, typeId: number, email: string): Promise<number | null> {
  const row = (await client.query(
    `SELECT id FROM records
      WHERE account_id=$1 AND object_type_id=$2 AND deleted_at IS NULL
        AND lower(btrim(data->>'email')) = lower(btrim($3))
      ORDER BY id LIMIT 1`,
    [acc, typeId, email]
  )).rows[0] as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

/** Контакт найден — берём; нет — заводим, если роли можно заводить контакты. */
async function contactFor(
  client: pg.PoolClient, acc: number, role: Role, person: { name: string; email: string }
): Promise<number> {
  const contactType = await resolveObjectType(client, acc, 'contact', 'contact');
  const existing = await existingContactId(client, acc, contactType.id, person.email);
  if (existing != null) return existing;
  if (!(await can('contact', role, 'create'))) {
    throw forbidden('Недостаточно прав: такого контакта нет, а заводить контакты вам нельзя');
  }
  return findOrCreateContact(client, acc, contactType.id, person);
}

/** Адреса самого сотрудника: внутренний ящик и подключённые ящики. */
async function ownAddresses(userId: number): Promise<Set<string>> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT lower(btrim(email_address)) AS email FROM email_mailboxes WHERE account_id=$1 AND user_id=$2
     UNION
     SELECT lower(btrim(imap_user)) FROM email_imap_accounts WHERE account_id=$1 AND user_id=$2`,
    [acc, userId]
  )).rows as { email: string | null }[];
  return new Set(rows.map((r) => r.email ?? '').filter(Boolean));
}

/**
 * Контакт письма — внешний человек, а не сам сотрудник.
 *
 * Было (жучок №197): из своего исходящего письма форма предлагала контактом
 * отправителя, то есть самого сотрудника, и он попадал в справочник клиентов.
 * Форма теперь берёт получателя, а сервер не заводит контакт на свой адрес,
 * кто бы его ни прислал.
 */
async function assertExternalContact(userId: number, email: string): Promise<void> {
  if ((await ownAddresses(userId)).has(email.toLowerCase())) {
    throw Object.assign(
      new Error('Это ваш собственный адрес — укажите адрес клиента или снимите отметку «Контакт»'),
      { status: 400 }
    );
  }
}

/** Письмо уже стало обращением — номер обращения, иначе null. */
async function ticketOfMessage(externalId: string, db: Db = pool): Promise<number | null> {
  const row = (await db.query(
    `SELECT a.record_id FROM record_actions a
       JOIN records r ON r.id = a.record_id
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'ticket'
      WHERE a.channel = 'email' AND a.external_id = $1 AND r.deleted_at IS NULL
      ORDER BY a.id LIMIT 1`,
    [externalId]
  )).rows[0] as { record_id: number } | undefined;
  return row ? Number(row.record_id) : null;
}

/**
 * Письмо → обращение: тот же конвейер, что у писем в ящик поддержки и у
 * мессенджеров (контакт, очередь линии, уведомления, SLA). Письмо, пришедшее в
 * ящик поддержки, запоминает его — из карточки можно ответить письмом.
 */
async function convertToTicket(
  messageId: number, viewer: Viewer, copyFiles: boolean,
  mail: { contactName: string; contactEmail: string; subject: string; text: string },
  confirm: ConfirmConversion,
): Promise<ConvertResult> {
  const { role, userId } = viewer;
  const meta = (await pool.query(
    `SELECT m.message_id AS "messageId", CASE WHEN a.support_line THEN m.imap_account_id END AS via
       FROM email_messages m LEFT JOIN email_imap_accounts a ON a.id = m.imap_account_id
      WHERE m.id = $1`, [messageId]
  )).rows[0] as { messageId: string | null; via: number | null } | undefined;
  const externalId = meta?.messageId ?? `mail-${messageId}`;
  // Повторная конвертация дописывала письмо в обращение второй раз (а письмо
  // из ящика поддержки и так уже обращение) — аудит 16.10.2026, M5.
  const already = await ticketOfMessage(externalId);
  if (already != null) {
    throw Object.assign(new Error(t('Письмо уже стало обращением №{v0}', { v0: already })), { status: 409, recordId: already });
  }
  // Обращение заводит контакт клиента сам — права на это проверяем заранее.
  await tx(async (client) => {
    const contactType = await resolveObjectType(client, await accountId(), 'contact', 'contact');
    const known = await existingContactId(client, await accountId(), contactType.id, mail.contactEmail);
    if (known == null && !(await can('contact', role, 'create'))) {
      throw forbidden('Недостаточно прав: такого контакта нет, а заводить контакты вам нельзя');
    }
  });
  const acc = await accountId();
  return tx(async client => {
    // Одновременные нажатия «Создать» не должны дважды добавлять одно письмо.
    await client.query('SELECT pg_advisory_xact_lock($1::int,hashtext($2))', [0x6d61696c, `${acc}:${externalId}`]);
    const prior = await ticketOfMessage(externalId, client);
    if (prior != null) throw Object.assign(new Error(t('Письмо уже стало обращением №{v0}', { v0: prior })), { status: 409, recordId: prior });
    const result = await ingestInTransaction(client, acc, {
      channel: 'email', externalId, mailId: messageId,
      from: { name: mail.contactName, email: mail.contactEmail },
      subject: mail.subject,
      text: (mail.text || mail.subject || FALLBACK_TITLE).slice(0, 20_000),
      ...(meta?.via != null ? { via: String(meta.via) } : {}),
    });
    if (!result.created) {
      if (!(await recordVisibleTo(result.recordId, viewer)) || !(await can('ticket', role, 'edit'))) {
        throw forbidden('Нет доступа на добавление письма в открытое обращение');
      }
      await assertMayHandleTicket(result.recordId, { userId, role }, client);
    }
    const attachmentsCopied = copyFiles
      ? await attachMailFiles(client, acc, result.recordId, result.actionId, messageId) : 0;
    await client.query('UPDATE email_messages SET contact_id=$1 WHERE id=$2 AND account_id=$3', [result.contactId, messageId, acc]);
    const converted: ConvertResult = {
      recordId: result.recordId, objectTypeKey: 'ticket', title: mail.subject || FALLBACK_TITLE,
      contactId: result.contactId, companyId: null, attachmentsCopied, created: result.created,
    };
    await confirm(client, converted);
    return converted;
  });
}

export async function convertMessage(
  viewer: MailViewer & { isStaff?: boolean },
  messageId: number,
  input: ConvertInput
): Promise<ConvertResult> {
  // Валидация на границе.
  if (!['task', 'dev_task', 'lead', 'deal', 'contract', 'ticket'].includes(input.target)) {
    throw Object.assign(new Error('Недопустимый тип конвертации'), { status: 400 });
  }
  // Обращение без клиента не бывает: переписка держится на его адресе.
  const withContact = input.withContact !== false || input.target === 'ticket';
  const contactEmail = (input.contactEmail ?? '').trim();
  if (withContact && !EMAIL_RE.test(contactEmail)) {
    throw Object.assign(new Error('Некорректный e-mail контакта'), { status: 400 });
  }

  // Письмо своего ящика; чужое/нет → 404.
  const message = await getMessage(viewer, messageId);
  if (!message) throw Object.assign(new Error('Письмо не найдено'), { status: 404 });

  const acc = await accountId();
  const role = viewer.role as Role;
  const actor: Viewer = { userId: viewer.userId, role, isStaff: viewer.isStaff ?? false };
  const contactName = input.contactName.trim() || contactEmail;
  const companyName = (input.companyName ?? '').trim();
  const title = input.target === 'ticket'
    ? message.subject || FALLBACK_TITLE : input.title.trim() || message.subject.trim() || FALLBACK_TITLE;
  // Права — до первой записи: отказ не должен оставлять за собой контакт.
  await assertCanConvert(role, viewer.userId, input.target);
  // Проверяем до создания контакта/организации: неудачная сделка не оставляет сирот.
  if (input.target === 'deal') {
    assertDealRules({ typeKey: 'deal', data: { next_action: input.nextAction?.trim() ?? '' }, status: null, mode: 'create' });
  }
  if (withContact) await assertExternalContact(viewer.userId, contactEmail);
  // Фаза 1: контакт-персона + опц. организация + «Работает у».
  // Найденные берём; новые заводим, только если роли это можно.
  return runConversion({
    acc, viewer: actor, messageId, input, title,
  }, async client => {
    if (input.target === 'ticket') return { contactId: null, companyId: null };
    const cId = withContact ? await contactFor(client, acc, role, { name: contactName, email: contactEmail }) : null;
    if (!companyName) return { contactId: cId, companyId: null };

    const typeId = await counterpartyTypeId(client, acc);
    let coId = await findCompany(client, acc, typeId, companyName);
    if (coId == null) {
      if (!(await can('counterparty', role, 'create'))) {
        throw forbidden('Недостаточно прав: такой организации нет, а заводить контрагентов вам нельзя');
      }
      coId = await createCompany(client, acc, typeId, companyName, viewer.userId);
    }
    if (cId != null) await linkPersonToCompany(client, cId, coId);
    return { contactId: cId, companyId: coId };
  }, (parties, confirm) => {
    if (input.target === 'ticket') {
      return convertToTicket(messageId, actor, input.copyAttachments === true, {
        contactName, contactEmail, subject: message.subject, text: message.bodyText,
      }, confirm);
    }
    return convertToRecord(acc, actor, messageId, message, input, title, parties, confirm);
  });
}

async function convertToRecord(
  acc: number, viewer: Viewer, messageId: number, message: { subject: string; bodyText: string },
  input: ConvertInput, title: string, { contactId, companyId }: Pick<ConvertResult, 'contactId' | 'companyId'>,
  confirm: ConfirmConversion,
): Promise<ConvertResult> {
  // Фаза 2: createRecord открывает собственную транзакцию.
  // task — без полей сделки/договора (data пустой); dev_task — _dev:true + разбор;
  // deal — amount+source; contract — number+amount.
  const isDev = input.target === 'dev_task';
  const isTask = input.target === 'task';
  const objectTypeKey: ConvertRecordTypeKey = input.target === 'dev_task' ? 'task' : input.target;
  let data: Record<string, unknown>;
  if (input.target === 'deal') {
    data = { amount: input.amount ?? null, source: DEAL_SOURCE, next_action: input.nextAction!.trim() };
  } else if (input.target === 'contract') {
    data = { number: input.number ?? null, amount: input.amount ?? null };
  } else if (input.target === 'lead') {
    data = { source: DEAL_SOURCE, email: contactId != null ? (input.contactEmail ?? '').trim() : '' };
  } else if (isDev) {
    data = { _dev: true };
  } else {
    data = {};
  }
  // У обычной задачи исполнитель и срок обязательны. Форма их спрашивает, но письмо
  // может прийти и от другого клиента API — тогда задачу берёт на себя тот, кто
  // конвертирует, со сроком на завтра: молча уронить создание хуже.
  // Для dev_task (входящие разработки) срок и исполнитель опциональны.
  const assigneeIds = isTask
    ? (input.assigneeIds?.length ? input.assigneeIds : [viewer.userId])
    : isDev
      ? (input.assigneeIds ?? [])
      : [];
  const dueAt = isTask
    ? (input.dueAt ?? defaultDueAt(await userTimezone(viewer.userId)))
    : isDev
      ? input.dueAt
      : undefined;

  let attachmentsCopied = 0;
  const result = (recordId: number): ConvertResult => ({
    recordId: Number(recordId), objectTypeKey, title, contactId, companyId, attachmentsCopied,
  });
  // Карточка, сообщение, файлы и связи сохраняются вместе. Сбой на последнем
  // шаге не оставит бесхозную сделку или занятый номер договора.
  const creation: CreationRecord = {
    objectTypeKey, title, counterpartyId: companyId ?? contactId,
    ...(input.projectId != null ? { projectId: input.projectId } : {}),
    data, assigneeIds, dueAt,
    [finishRecordCreation]: async (client, recordId) => {
      if (isDev) {
        await client.query(
          `INSERT INTO dev_intake_state (record_id, account_id, state)
           VALUES ($1, $2, 'open')
           ON CONFLICT (record_id) DO NOTHING`,
          [recordId, acc],
        );
      }
      const actionId = await appendEmailBody(client, recordId, viewer.userId, message.subject, message.bodyText, messageId);
      if (input.copyAttachments) attachmentsCopied = await attachMailFiles(client, acc, recordId, actionId, messageId);
      if (contactId != null) {
        await client.query('UPDATE email_messages SET contact_id=$1 WHERE id=$2', [contactId, messageId]);
        // Человек, с которым переписка, — отдельно от контрагента-организации.
        if (companyId != null) await client.query('UPDATE records SET contact_id=$1 WHERE id=$2', [contactId, recordId]);
      }
      // «Следующий шаг»: письмо помнит свою задачу, пока она открыта (#177).
      if ((isTask || isDev) && input.nextStep) {
        await rememberNextStep(client, acc, messageId, recordId, viewer.userId);
        // Письмо уже привязано к договору или сделке (#292) — задача видна и там.
        // Только с записями, которые видит автор: чужой договор связью не раскрываем.
        const linked = (await client.query<{ id: number | string }>(
          `SELECT l.record_id AS id FROM communication_links l
             JOIN records r ON r.id=l.record_id AND r.deleted_at IS NULL
            WHERE l.account_id=$2 AND l.message_id=$1 AND l.state='linked'`, [messageId, acc])).rows;
        for (const row of linked) {
          if (!(await recordVisibleTo(Number(row.id), viewer))) continue;
          await client.query("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'rel')", [recordId, Number(row.id)]);
        }
      }
      await confirm(client, result(recordId));
    },
  };
  const record = await createRecord(creation, viewer.userId);
  return result(record.id);
}
