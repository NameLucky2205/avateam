import type pg from 'pg';
import { tx } from '../db.js';
import { emit } from '../events.js';
import { phoneKey, t } from '@avateam/shared';
import { accountId } from '../metamodel.js';
import { log } from '../logger.js';
import { onClientMessage, routeNewTicket, type TicketRef } from '../helpdesk/queue.js';
import { applyTicketDeadline } from '../helpdesk/sla.js';
import type { ChannelFile } from './bots/updates.js';
import { resolveTicketType, resolveSla } from './helpdesk.js';
import { mergeRostelecomCallMetadata } from './rostelecom-state.js';
import { autoLinkTicketAction } from '../crm/communication-links.js';

/**
 * Омниканальный inbound-роутер: «источник → лицо или задача».
 *
 * Любое входящее сообщение (e-mail, мессенджер, звонок) приводится к одной
 * семантике: найти/создать Контакт (лицо), найти/создать открытую Задачу
 * по этому контакту в этом канале, дописать действие и эмитировать событие.
 */

// --- Типы ---------------------------------------------------------------

export type Channel = 'email' | 'telegram' | 'whatsapp' | 'max' | 'phone';

export const CHANNELS: readonly Channel[] = ['email', 'telegram', 'whatsapp', 'max', 'phone'];

export function isChannel(value: unknown): value is Channel {
  return typeof value === 'string' && (CHANNELS as readonly string[]).includes(value);
}

export interface InboundFrom {
  name?: string;
  email?: string;
  phone?: string;
  handle?: string;
}

/** Сообщение пришло через бота из channel_bots, а не через бот из переменной окружения. */
export interface InboundBot {
  id: number;
  /** Ключ события платформы: повторная доставка с тем же ключом пропускается. */
  eventKey: string;
  /** Постоянный id пользователя мессенджера — по нему клиент узнаётся без ника. */
  senderId: string;
  /** Команда для новых обращений; null — команда по умолчанию. */
  teamId: number | null;
  /** Проект новых обращений (в Планфиксе — шаблон задачи бота). */
  projectId?: number | null;
  /** С какого номера отвечать (channelId Wazzup) — запоминается у входящего сообщения. */
  via?: string;
}

export interface InboundMessage {
  channel: Channel;
  externalId: string;
  from: InboundFrom;
  subject?: string;
  text: string;
  bot?: InboundBot;
  /** Команда новых обращений без бота (ящик поддержки); null — команда по умолчанию. */
  teamId?: number | null;
  /** Обращение, которое продолжает сообщение (тег в теме письма, ответ на письмо из ленты). */
  threadRecordId?: number | null;
  /**
   * Обращение, из карточки которого сотрудник сам начал звонок (GitLab #290):
   * звонок ложится в него, даже если набран номер организации или обращение закрыто.
   */
  originRecordId?: number | null;
  /** Откуда отвечать (ящик поддержки) — запоминается у входящего сообщения. */
  via?: string;
  /** Файлы клиента из мессенджера: скачает воркер (bots/files.ts). */
  files?: ChannelFile[];
  /** Письмо ящика поддержки (email_messages.id): лента ведёт к нему кнопкой «Открыть письмо». */
  mailId?: number;
  /** Verified provider call; ordinary manual phone messages keep their old shape. */
  call?: PhoneCallMetadata;
}

export interface PhoneCallMetadata {
  provider: 'rostelecom';
  domain?: string;
  sessionId: string;
  direction: 'incoming' | 'outbound';
  eventAt: string;
  fromNumber: string;
  requestNumber: string;
  fromPin?: string;
  requestPin?: string;
  disconnectReason?: string;
  recordingAvailable: boolean;
  outcome?: 'answered' | 'missed' | 'not_answered' | 'unknown';
  outcomeSource?: 'events' | 'call_info' | 'unknown';
  /** Соединение с АТС не означает, что клиенту ответил подтверждённый сотрудник. */
  answerEvidence?: 'operator' | 'pbx' | 'unknown';
  durationSeconds?: number | null;
  requestedNumber?: string | null;
  answeredAt?: string | null;
  endedAt?: string | null;
  answeredBy?: { extension: string | null; sipUri: string | null; displayName: string | null;
    employeeId: number | null; employeeName: string | null } | null;
  ivrSelection?: string | null;
  ivrSelectionAvailable?: boolean;
  historyComplete?: boolean;
  /** Сотрудник, начавший звонок из карточки (GitLab #290). */
  initiatedBy?: { id: number; name: string };
  route?: Array<{ state: string; type?: string; occurredAt: string; from: string | null; target: string | null;
    fromExtension: string | null; targetExtension: string | null; fromName?: string | null; targetName?: string | null }>;
}

export type InboundPhoneCall = InboundMessage & { channel: 'phone'; call: PhoneCallMetadata };

/**
 * Название канала так, как оно записано в метамодели обращения.
 *
 * В data.channel уходил внутренний ключ ('telegram', 'email'), а в поле «Канал»
 * у типа «Обращение» перечислены человеческие значения — фильтр и группировка
 * такое обращение не видели. Одно поле — одна система значений.
 */
export const CHANNEL_LABEL: Record<Channel, string> = {
  email: 'E-mail',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  max: 'MAX',
  phone: 'Телефон',
};

/**
 * Ключ канала по ключу или подписи. В обращениях data.channel хранит подпись
 * («Telegram»), а отправка искала ключ («telegram») — и ответ клиенту не уходил
 * ни в один канал.
 */
export function channelKeyOf(value: unknown): Channel | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  if (isChannel(v)) return v;
  return CHANNELS.find((c) => CHANNEL_LABEL[c].toLowerCase() === v);
}

export interface IngestResult {
  contactId: number;
  recordId: number;
  actionId: number;
  created: boolean;
}

// --- Константы ----------------------------------------------------------

const TITLE_MAX = 80;
const DEFAULT_CONTACT_TITLE = 'Контакт';
const DEFAULT_TASK_TITLE = 'Входящее обращение';
/** Сколько дней «Решено» ещё считается той же перепиской (см. findOpenTask). */
const REOPEN_RESOLVED_DAYS = 7;

const lg = log('inbound');

/**
 * Таксономия доменных событий (`DomainEventType`) пока не содержит
 * `'message.received'`, но колонка `domain_events.type` — свободный TEXT.
 * Мост на границе вызова `emit`, чтобы не править общий тип.
 */
const MESSAGE_RECEIVED = 'message.received';

// --- Вспомогательные функции -------------------------------------------

/** Идентификаторы контакта, которые есть в сообщении (email/phone/handle). */
interface ContactIdentifiers {
  email?: string;
  phone?: string;
  handle?: string;
}

function pickIdentifiers(from: InboundFrom): ContactIdentifiers {
  const ids: ContactIdentifiers = {};
  if (from.email) ids.email = from.email;
  if (from.phone) ids.phone = from.phone;
  if (from.handle) ids.handle = from.handle;
  return ids;
}

/** Первая непустая строка текста, обрезанная до TITLE_MAX символов. */
function firstLine(text: string): string {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return '';
  return line.length > TITLE_MAX ? line.slice(0, TITLE_MAX) : line;
}

/** Имя похоже на имя: есть хотя бы две буквы или цифры подряд («Ян», «Li», «Ольга 🌸»). */
function meaningfulName(name: string | undefined): string | undefined {
  const value = name?.trim();
  return value && /[\p{L}\p{N}]{2,}/u.test(value) ? value : undefined;
}

/**
 * Заголовок контакта: имя → email → телефон → handle → дефолт.
 *
 * Было (жучок №138): имя бралось из профиля мессенджера как есть, и в начале
 * справочника стояли контакты «훽», «🥥», «.», «~» — найти такого человека
 * поиском было нельзя, а в списке он выглядел мусором. Ник из одних значков
 * пропускаем: заголовком становится почта, телефон или @ник. Сам ник
 * остаётся в data.name — он не теряется.
 */
export function contactTitle(from: InboundFrom): string {
  return meaningfulName(from.name) || from.email || from.phone || from.handle || DEFAULT_CONTACT_TITLE;
}

/** data контакта: только реально присутствующие ключи. */
function contactData(from: InboundFrom): Record<string, string> {
  const data: Record<string, string> = {};
  if (from.name) data.name = from.name;
  if (from.email) data.email = from.email;
  if (from.phone) data.phone = from.phone;
  // Ник мессенджера пишем в то же поле, что показывает карточка контакта
  // («Telegram»), иначе он оседал в data.handle и нигде не был виден.
  if (from.handle) data.telegram = from.handle;
  return data;
}

/** Заголовок задачи: тема → первая строка текста → дефолт. */
function taskTitle(msg: InboundMessage): string {
  const subject = msg.subject?.trim();
  if (subject) return subject.length > TITLE_MAX ? subject.slice(0, TITLE_MAX) : subject;
  const line = firstLine(msg.text);
  if (line) return line;
  return DEFAULT_TASK_TITLE;
}

/** Тип действия по каналу: e-mail → 'email', остальное → 'message'. */
function actionType(channel: Channel): 'email' | 'message' {
  return channel === 'email' ? 'email' : 'message';
}

// --- Резолвинг метамодели в транзакции ---------------------------------

export interface ObjectTypeRef {
  id: number;
  statusSetId: number | null;
}

export async function resolveObjectType(
  client: pg.PoolClient,
  acc: number,
  key: string,
  base: string
): Promise<ObjectTypeRef> {
  const row = (
    await client.query(
      'SELECT id, status_set_id FROM object_types WHERE account_id=$1 AND key=$2 AND base=$3 LIMIT 1',
      [acc, key, base]
    )
  ).rows[0];
  if (!row) {
    throw Object.assign(new Error(t('Тип объекта «{v0}» не найден', { v0: key })), { status: 500 });
  }
  return { id: row.id as number, statusSetId: (row.status_set_id as number | null) ?? null };
}

/** Начальный статус набора: is_initial → position → id. */
async function initialStatusId(
  client: pg.PoolClient,
  statusSetId: number | null
): Promise<number | null> {
  if (statusSetId == null) return null;
  const row = (
    await client.query(
      `SELECT id FROM statuses
       WHERE status_set_id=$1
       ORDER BY is_initial DESC, position, id
       LIMIT 1`,
      [statusSetId]
    )
  ).rows[0];
  return row ? (row.id as number) : null;
}

// --- Контакт ------------------------------------------------------------

/** Поиск контакта по любому из переданных идентификаторов (email/phone/handle). */
async function findContact(
  client: pg.PoolClient,
  acc: number,
  contactTypeId: number,
  ids: ContactIdentifiers
): Promise<number | null> {
  const conditions: string[] = [];
  const params: unknown[] = [acc, contactTypeId];
  // Почта — без учёта регистра и пробелов: «Ivan@Clinic.ru » и «ivan@clinic.ru» —
  // один человек.
  if (ids.email) conditions.push(`lower(btrim(data->>'email')) = lower(btrim($${params.push(ids.email)}))`);
  // Телефон — по ключу (0131, shared/phone.ts) среди всех номеров карточки:
  // «+7 (914) …» и «8914…» — один номер. Номер, вписанный автоматически из
  // подписи письма, не подтверждён: клиент мессенджера с таким номером к
  // контакту не привязывается (contact-link.ts).
  const key = phoneKey(ids.phone);
  if (key) {
    const idx = params.push(key);
    conditions.push(`(($${idx} = ANY(phone_keys(data->>'phone') || phone_keys(data->>'phones')))
      AND phone_key(data->>'_phoneFromSignature') IS DISTINCT FROM $${idx})`);
  }
  if (ids.handle) {
    // data.telegram — ключ метамодели, data.handle — как писали раньше:
    // старые записи должны продолжать находиться.
    const idx = params.push(ids.handle);
    conditions.push(`data->>'telegram' = $${idx}`);
    conditions.push(`data->>'handle' = $${idx}`);
  }
  if (conditions.length === 0) return null;

  const row = (
    await client.query(
      // Контакт из корзины не воскрешаем: сообщение должно лечь на живой контакт
      // или завести новый, а не оживить удалённый дубль.
      `SELECT id FROM records
       WHERE account_id=$1 AND object_type_id=$2 AND deleted_at IS NULL AND (${conditions.join(' OR ')})
       ORDER BY id
       LIMIT 1`,
      params
    )
  ).rows[0];
  return row ? (row.id as number) : null;
}

async function createContact(
  client: pg.PoolClient,
  acc: number,
  contactTypeId: number,
  from: InboundFrom
): Promise<number> {
  const row = (
    await client.query(
      `INSERT INTO records (account_id, object_type_id, status_id, title, data, team_id)
       VALUES ($1,$2,NULL,$3,$4,(SELECT id FROM teams WHERE account_id=$1 AND is_default LIMIT 1))
       RETURNING id`,
      [acc, contactTypeId, contactTitle(from), JSON.stringify(contactData(from))]
    )
  ).rows[0];
  if (!row) throw Object.assign(new Error('Не удалось создать контакт'), { status: 500 });
  return row.id as number;
}

export async function findOrCreateContact(
  client: pg.PoolClient,
  acc: number,
  contactTypeId: number,
  from: InboundFrom
): Promise<number> {
  const existing = await findContact(client, acc, contactTypeId, pickIdentifiers(from));
  if (existing != null) return existing;
  return createContact(client, acc, contactTypeId, from);
}

/**
 * Контакт отправителя бота: по постоянному id пользователя мессенджера.
 *
 * Раньше клиент узнавался только по email, телефону или @нику. У MAX ника нет
 * никогда, в Telegram — не у всех, и каждое сообщение такого человека заводило
 * новый контакт и новое обращение. Id пользователя есть всегда и не меняется.
 */
async function contactForSender(
  client: pg.PoolClient,
  acc: number,
  contactTypeId: number,
  channel: Channel,
  senderId: string,
  from: InboundFrom
): Promise<number> {
  // Два первых сообщения одного человека, пришедшие одновременно, иначе
  // завели бы два контакта. Двухключевая форма со своим пространством: не
  // пересекается с одноключевыми блокировками по id записи (comments.ts).
  await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [IDENTITY_LOCK_SPACE, `${acc}:${channel}:${senderId}`]);
  const known = (
    await client.query(
      `SELECT ci.contact_id FROM channel_identities ci
         JOIN records r ON r.id = ci.contact_id AND r.deleted_at IS NULL
        WHERE ci.account_id=$1 AND ci.channel=$2 AND ci.external_user_id=$3`,
      [acc, channel, senderId]
    )
  ).rows[0];
  if (known) return Number(known.contact_id);
  // Неизвестный отправитель: живой контакт по нику — только если ник не
  // закреплён за ДРУГИМ пользователем мессенджера. Ник освобождают и
  // перекупают, и новый владелец иначе попал бы в переписку прежнего клиента.
  let contactId = await findContact(client, acc, contactTypeId, pickIdentifiers(from));
  if (contactId != null) {
    const taken = await client.query(
      `SELECT 1 FROM channel_identities
        WHERE account_id=$1 AND channel=$2 AND contact_id=$3 AND external_user_id <> $4 LIMIT 1`,
      [acc, channel, contactId, senderId]
    );
    if (taken.rowCount) contactId = null;
  }
  contactId ??= await createContact(client, acc, contactTypeId, from);
  await client.query(
    `INSERT INTO channel_identities (account_id, channel, external_user_id, contact_id)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (account_id, channel, external_user_id) DO UPDATE SET contact_id = EXCLUDED.contact_id`,
    [acc, channel, senderId, contactId]
  );
  return contactId;
}

/** Пространство advisory-блокировок привязки «пользователь мессенджера → контакт» («chid»). */
const IDENTITY_LOCK_SPACE = 0x63686964;

// --- Задача -------------------------------------------------------------

/**
 * Поиск ОТКРЫТОЙ задачи по контакту в этом канале.
 * Открыта = статус активен (active=true) ИЛИ статус не задан (status_id IS NULL)
 * ИЛИ «Решено» не дольше REOPEN_RESOLVED_DAYS дней назад.
 */
async function findOpenTask(
  client: pg.PoolClient,
  acc: number,
  taskTypeId: number,
  contactId: number,
  channel: Channel,
  botId: number | null
): Promise<number | null> {
  const row = (
    await client.query(
      `SELECT r.id FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
       WHERE r.account_id=$1
         AND r.object_type_id=$2
         -- Переписка держится на человеке (0131): организацию у обращения
         -- можно привязать или сменить — разговор от этого не рвётся.
         AND r.contact_id=$3
         AND r.deleted_at IS NULL
         -- У каждого бота своя переписка, как в Планфиксе: клиент, написавший
         -- в бот ЛИС и в бот техподдержки, ведёт два разных обращения. Сообщение
         -- без бота (бот из переменной окружения) не прилипает к обращению бота.
         AND (($6::text IS NULL AND r.data->>'botId' IS NULL) OR r.data->>'botId' = $6)
         -- Ищем и по названию канала, и по прежнему ключу: обращения,
         -- заведённые до перехода на человеческие значения, тоже должны
         -- продолжаться, а не порождать второе обращение на тот же разговор.
         AND r.data->>'channel' IN ($4, $5)
         -- «Решено» недавно — та же переписка: «спасибо» или «опять не работает»
         -- возвращает обращение в работу (как в Планфиксе), а не заводит новое
         -- без связи со старым. «Закрыто» — окончательно.
         AND (r.status_id IS NULL OR s.active = TRUE
              OR (s.key = 'resolved' AND r.status_since > now() - make_interval(days => $7)))
       ORDER BY r.id DESC
       LIMIT 1`,
      [acc, taskTypeId, contactId, CHANNEL_LABEL[channel], channel, botId == null ? null : String(botId),
        REOPEN_RESOLVED_DAYS]
    )
  ).rows[0];
  return row ? (row.id as number) : null;
}

/**
 * Обращение, на которое явно ответил клиент (тег в теме, ответ на письмо из
 * ленты): продолжаем его, если оно открыто или решено недавно — так же, как
 * findOpenTask. Закрытое — нет: после «Закрыто» начинается новое.
 *
 * Только того же клиента. Было (аудит 16.10.2026): письмо любого отправителя
 * с «[#60627]» в теме дописывалось в чужое обращение, а ответ оператора уходил
 * на адрес последнего входящего — постороннему. Номера идут подряд, подобрать
 * легко. Теперь отправитель должен быть клиентом обращения (contact_id) или
 * человеком той же организации; иначе письмо заводит своё обращение.
 */
async function threadTask(
  client: pg.PoolClient, acc: number, taskTypeId: number, id: number | null | undefined, contactId: number
): Promise<number | null> {
  if (id == null) return null;
  const row = (await client.query(
    `SELECT r.id FROM records r LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id = $1 AND r.account_id = $2 AND r.object_type_id = $3 AND r.deleted_at IS NULL
        AND (r.contact_id = $5
             -- Коллега клиента из той же организации — тот же разговор.
             OR (r.counterparty_id IS NOT NULL
                 AND r.counterparty_id = (SELECT p.counterparty_id FROM records p WHERE p.id = $5)))
        AND (r.status_id IS NULL OR s.active = TRUE
             OR (s.key = 'resolved' AND r.status_since > now() - make_interval(days => $4)))`,
    [id, acc, taskTypeId, REOPEN_RESOLVED_DAYS, contactId]
  )).rows[0] as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

/**
 * Новое обращение после «Закрыто» помнит прежнее.
 *
 * Было: клиент писал после закрытия — заводилось обращение без связи со
 * старым, и оператор не видел, что это тот же разговор (аудит 12.10.2026).
 * Стало: связь «продолжение» (record_links kind='followup') и строка в ленте.
 */
async function linkPreviousTicket(
  client: pg.PoolClient, acc: number, taskTypeId: number, ticketId: number, contactId: number, botId: number | null
): Promise<void> {
  const prev = (await client.query(
    `SELECT r.id FROM records r
      WHERE r.account_id = $1 AND r.object_type_id = $2 AND r.contact_id = $3 AND r.id <> $4 AND r.deleted_at IS NULL
        AND (($5::text IS NULL AND r.data->>'botId' IS NULL) OR r.data->>'botId' = $5)
      ORDER BY r.id DESC LIMIT 1`,
    [acc, taskTypeId, contactId, ticketId, botId == null ? null : String(botId)]
  )).rows[0] as { id: number } | undefined;
  if (!prev) return;
  await client.query(`INSERT INTO record_links (from_id, to_id, kind) VALUES ($1, $2, 'followup')`, [ticketId, prev.id]);
  await client.query(
    `INSERT INTO record_actions (record_id, type, text, payload) VALUES ($1, 'system', $2, $3::jsonb)`,
    [ticketId, `продолжение обращения №${prev.id}`, JSON.stringify({ kind: 'followup', recordId: Number(prev.id) })]
  );
}

async function createTask(
  client: pg.PoolClient,
  acc: number,
  taskType: { id: number; statusSetId: number | null },
  contactId: number,
  msg: InboundMessage,
  extra: Record<string, unknown> = {}
): Promise<number> {
  const statusId = await initialStatusId(client, taskType.statusSetId);
  // channel — подпись для людей и фильтров, channelKey — ключ для отправки
  // ответа: по подписи отправка не находила канал, и ответ клиенту не уходил.
  const data = {
    channel: CHANNEL_LABEL[msg.channel],
    channelKey: msg.channel,
    externalId: msg.externalId,
    ...(msg.bot ? { botId: msg.bot.id, eventKey: msg.bot.eventKey, senderId: msg.bot.senderId } : {}),
    ...extra,
  };
  /*
   * Срок SLA ставится сразу, как у записи, созданной вручную (createRecord).
   * Без него обращение из мессенджера не попадало в контроль просрочек, а в
   * карточке не было «Ответить до» — лимит статуса «Новое» не работал вовсе.
   *
   * Исполнителя здесь нет намеренно: обращение падает в общую очередь линии,
   * а кому оно достанется, решает helpdesk/queue.ts (решение владельца 12.10.2026).
   */
  const row = (
    await client.query(
      `INSERT INTO records (account_id, object_type_id, status_id, title, contact_id, counterparty_id, data, team_id,
                            project_id, sla_deadline_at)
       VALUES ($1,$2,$3,$4,$5,
               -- Контрагент обращения — организация человека («Работает у»), как у договора.
               (SELECT org.id FROM records c JOIN records org ON org.id = c.counterparty_id AND org.deleted_at IS NULL
                  JOIN object_types oot ON oot.id = org.object_type_id AND oot.key = 'counterparty'
                 WHERE c.id = $5),
               $6,
               COALESCE((SELECT id FROM teams WHERE account_id=$1 AND id=$7::bigint),
                        (SELECT id FROM teams WHERE account_id=$1 AND is_default LIMIT 1)),
               (SELECT id FROM records WHERE account_id=$1 AND id=$8::bigint AND deleted_at IS NULL),
               (SELECT now() + make_interval(mins => time_limit_minutes) FROM statuses
                 WHERE id = $3 AND time_limit_minutes IS NOT NULL))
       RETURNING id`,
      [acc, taskType.id, statusId, taskTitle(msg), contactId, JSON.stringify(data), msg.bot?.teamId ?? msg.teamId ?? null,
        msg.bot?.projectId ?? null]
    )
  ).rows[0];
  if (!row) throw Object.assign(new Error('Не удалось создать обращение'), { status: 500 });
  return row.id as number;
}

// --- Действие -----------------------------------------------------------

async function appendAction(
  client: pg.PoolClient,
  taskId: number,
  msg: InboundMessage
): Promise<number> {
  const payload = {
    subject: msg.subject ?? null,
    from: msg.from,
    ...(msg.bot ? { botId: msg.bot.id, eventKey: msg.bot.eventKey, senderId: msg.bot.senderId } : {}),
    ...((msg.bot?.via ?? msg.via) ? { via: msg.bot?.via ?? msg.via } : {}),
    ...(msg.mailId != null ? { messageId: msg.mailId } : {}),
    ...(msg.call ? { call: msg.call } : {}),
    // В ленту — что за файлы; откуда их брать (file_id, ссылка) — только в очередь.
    ...(msg.files?.length ? { files: msg.files.map((f) => ({ kind: f.kind, ...(f.name ? { name: f.name } : {}),
      ...(f.size != null ? { size: f.size } : {}) })) } : {}),
  };
  const row = (
    await client.query(
      `INSERT INTO record_actions (record_id, type, direction, channel, external_id, text, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id`,
      [taskId, msg.call ? 'call' : actionType(msg.channel), msg.call?.direction === 'outbound' ? 'out' : 'in',
        msg.channel, msg.externalId, msg.text, JSON.stringify(payload)]
    )
  ).rows[0];
  if (!row) throw Object.assign(new Error('Не удалось добавить действие'), { status: 500 });
  const actionId = row.id as number;
  for (const [index, file] of (msg.files ?? []).entries()) {
    await client.query(
      `INSERT INTO channel_file_queue (account_id, record_id, action_id, bot_id, channel, file_index, file)
       SELECT r.account_id, r.id, $2, $3, $4, $5, $6::jsonb FROM records r WHERE r.id = $1
       ON CONFLICT (action_id, file_index) DO NOTHING`,
      [taskId, actionId, msg.bot?.id ?? null, msg.channel, index, JSON.stringify(file)]
    );
  }
  return actionId;
}

/**
 * Кому сообщить о входящем.
 *
 * Было: приём только писал действие и событие message.received — о новом
 * обращении и о новом сообщении клиента не узнавал никто, а сценарии и
 * вебхуки «Запись создана» таких обращений не видели.
 *
 * Стало: новая запись — событие record.created; обращение уходит в очередь
 * линии (helpdesk/queue.ts): автораспределение или уведомление всей линии.
 * Сообщение в существующее обращение возвращает его в работу и уведомляет
 * исполнителей, а без них — линию.
 */
async function announce(
  client: pg.PoolClient, acc: number, ticket: TicketRef, msg: { created: boolean; isTicket: boolean; text: string; incoming?: boolean }
): Promise<void> {
  // Сообщение клиента важнее оповещений о нём: сбой очереди (уведомления,
  // распределение) откатывается до точки сохранения, а само сообщение остаётся.
  // Иначе платформа получала бы 500 и повторяла доставку без конца.
  await client.query('SAVEPOINT inbound_announce');
  try {
    await announceUnsafe(client, acc, ticket, msg);
    await client.query('RELEASE SAVEPOINT inbound_announce');
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT inbound_announce');
    lg.error({ err, recordId: ticket.recordId }, 'очередь обращений: оповещение о входящем не прошло');
  }
}

async function announceUnsafe(
  client: pg.PoolClient, acc: number, ticket: TicketRef, msg: { created: boolean; isTicket: boolean; text: string; incoming?: boolean }
): Promise<void> {
  if (msg.created) {
    await emit(client, { accountId: acc, aggregateType: 'record', aggregateId: ticket.recordId, type: 'record.created',
      payload: { objectTypeKey: msg.isTicket ? 'ticket' : 'task' }, actorId: null });
  }
  if (!msg.isTicket || msg.incoming === false) return;
  if (msg.created) await routeNewTicket(client, acc, ticket);
  else await onClientMessage(client, acc, ticket.recordId, msg.text);
}

// --- Публичный API ------------------------------------------------------

/** Контакт → открытое обращение (своё у каждого бота) → действие → событие. */
export async function ingestInTransaction(client: pg.PoolClient, acc: number, msg: InboundMessage): Promise<IngestResult> {
  const contactType = await resolveObjectType(client, acc, 'contact', 'contact');
  // Обращения идут в тип «Обращение» (если заведён служба поддержки), иначе — в задачи.
  const ticketType = await resolveTicketType(client, acc);

  const contactId = msg.bot
    ? await contactForSender(client, acc, contactType.id, msg.channel, msg.bot.senderId, msg.from)
    : await findOrCreateContact(client, acc, contactType.id, msg.from);

  const originTicket = msg.originRecordId == null ? null : (await client.query<{ id: number }>(
    `SELECT id FROM records WHERE id=$1 AND account_id=$2 AND object_type_id=$3 AND deleted_at IS NULL`,
    [msg.originRecordId, acc, ticketType.id])).rows[0]?.id ?? null;
  const existingTaskId = (originTicket == null ? null : Number(originTicket))
    ?? (await threadTask(client, acc, ticketType.id, msg.threadRecordId, contactId))
    ?? await findOpenTask(client, acc, ticketType.id, contactId, msg.channel, msg.bot?.id ?? null);
  /*
   * Исходящий звонок без открытого обращения клиента (GitLab #297).
   *
   * Было: сотрудник сам позвонил клиенту — заводилось обращение «Исходящий
   * звонок …» со сроком ответа, а через час руководителям уходило «обращение
   * никто не взял». Отвечать там некому: клиент ничего не спрашивал.
   * Стало: такой звонок ложится в ленту самого контакта — он виден в карточке
   * и в журнале коммуникаций, но очередь, срок и эскалацию не трогает.
   * «Не дозвонились» — так же. В уже открытое обращение звонок ложится как раньше.
   */
  if (existingTaskId == null && msg.call?.direction === 'outbound') {
    const actionId = await appendAction(client, contactId, msg);
    await autoLinkTicketAction(client, acc, actionId, contactId);
    await emit(client, { accountId: acc, aggregateType: 'record', aggregateId: contactId,
      type: 'call.completed' as Parameters<typeof emit>[1]['type'],
      payload: { channel: msg.channel, contactId, actionId, created: false } });
    return { contactId, recordId: contactId, actionId, created: false };
  }

  const created = existingTaskId == null;
  // При создании нового обращения проставляем уровень SLA и требование юрлица.
  let ticketExtra: Record<string, unknown> = {};
  if (ticketType.isTicket && created) {
    const sla = await resolveSla(client, acc, contactId);
    ticketExtra = { slaLevel: sla.level, needsCompany: sla.needsCompany };
  }
  const taskId = existingTaskId ?? (await createTask(client, acc, ticketType, contactId, msg, ticketExtra));
  if (created && ticketType.isTicket) {
    await linkPreviousTicket(client, acc, ticketType.id, taskId, contactId, msg.bot?.id ?? null);
    await applyTicketDeadline(client, acc, taskId);
  }

  const actionId = await appendAction(client, taskId, msg);
  // Сообщение и звонок — к договору или сделке клиента по общему правилу (#292).
  // Письмо ящика поддержки привязывается как письмо, при приёме почты.
  if (msg.mailId == null) await autoLinkTicketAction(client, acc, actionId, taskId);
  await announce(client, acc, { recordId: taskId, typeId: ticketType.id, title: taskTitle(msg) },
    { created, isTicket: ticketType.isTicket, text: msg.text, incoming: msg.call?.direction !== 'outbound' });

  await emit(client, {
    accountId: acc,
    aggregateType: 'record',
    aggregateId: taskId,
    // 'message.received' — валидный TEXT в БД; мост через типовую таксономию.
    type: (msg.call ? 'call.completed' : MESSAGE_RECEIVED) as Parameters<typeof emit>[1]['type'],
    payload: { channel: msg.channel, contactId, actionId, created, ...(msg.bot ? { botId: msg.bot.id } : {}) },
  });

  return { contactId, recordId: taskId, actionId, created };
}

/** Отметить событие бота принятым; false — его уже принимали (повтор доставки). */
async function claimEvent(client: pg.PoolClient, acc: number, bot: InboundBot): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO channel_inbound_seen (account_id, bot_id, event_key) VALUES ($1,$2,$3)
     ON CONFLICT DO NOTHING RETURNING bot_id`,
    [acc, bot.id, bot.eventKey]
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Принять входящее сообщение: контакт → открытая задача в канале → действие → событие.
 * Всё в одной транзакции; возвращает идентификаторы и флаг создания новой задачи.
 */
export async function ingestInbound(msg: InboundMessage): Promise<IngestResult> {
  const acc = await accountId();
  return tx((client) => ingestInTransaction(client, acc, msg));
}

/**
 * One call action per tenant/provider session. The lock and action are in the
 * same transaction: a failure rolls everything back and delivery can retry.
 * A deleted/hidden action still counts, so replay never resurrects it.
 */
export async function ingestPhoneCall(msg: InboundPhoneCall): Promise<IngestResult | null> {
  const acc = await accountId();
  return tx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [0x70686f6e, `${acc}:${msg.externalId}`]);
    const existing = await client.query(
      `SELECT a.id FROM record_actions a JOIN records r ON r.id=a.record_id
       WHERE r.account_id=$1 AND a.channel='phone' AND a.external_id=$2 LIMIT 1`,
      [acc, msg.externalId],
    );
    if (existing.rows.length > 0) return null;
    return ingestInTransaction(client, acc, msg);
  });
}

/**
 * Обогащение звонка не создаёт второе обращение и не меняет его клиента/владельца.
 * Вызывается внутри транзакции технического журнала под тем же lock сессии.
 */
export async function upsertPhoneCallInTransaction(
  client: pg.PoolClient, acc: number, msg: InboundPhoneCall,
): Promise<IngestResult | null> {
  const existing = (await client.query<{ id: number; call: PhoneCallMetadata | null }>(
    `SELECT a.id,a.payload->'call' AS call FROM record_actions a JOIN records r ON r.id=a.record_id
     WHERE r.account_id=$1 AND a.channel='phone' AND a.external_id=$2 LIMIT 1`,
    [acc, msg.externalId],
  )).rows[0];
  if (existing) {
    await client.query(
      `UPDATE record_actions a SET payload=jsonb_set(COALESCE(a.payload,'{}'::jsonb),'{call}',$3::jsonb,true)
       FROM records r WHERE a.id=$2 AND r.id=a.record_id AND r.account_id=$1`,
      [acc, existing.id, JSON.stringify(mergeRostelecomCallMetadata(existing.call, msg.call))],
    );
    return null;
  }
  return ingestInTransaction(client, acc, msg);
}

/**
 * Принять сообщение бота; null — это событие уже принято раньше.
 *
 * Отметка о приёме и само обращение — одна транзакция: если обработка упала,
 * отметка откатывается, и повтор доставки от платформы не будет пропущен.
 */
export async function ingestBotMessage(msg: InboundMessage & { bot: InboundBot }): Promise<IngestResult | null> {
  const acc = await accountId();
  return tx(async (client) => ((await claimEvent(client, acc, msg.bot)) ? ingestInTransaction(client, acc, msg) : null));
}

/** Отметить служебное событие бота (начало диалога); false — повтор. */
export async function claimBotEvent(bot: InboundBot): Promise<boolean> {
  const acc = await accountId();
  return tx((client) => claimEvent(client, acc, bot));
}
