/**
 * Ответ клиенту в мессенджер, из которого пришло обращение.
 *
 * Куда отвечать, решает сервер по последнему ВХОДЯЩЕМУ сообщению обращения:
 * канал, чат и бот записаны при приёме и пользователем не правятся. Поля
 * записи (data.externalId, data.botId) для этого не годятся: их может править
 * любой, у кого есть право правки, и тогда бот компании написал бы кому угодно.
 * Обращение без бота отвечает через бот из переменной окружения, как раньше.
 */
import { autoLinkReply } from '../../crm/communication-links.js';
import { pool, tx, type Db } from '../../db.js';
import { accountId } from '../../metamodel.js';
import { queueSupportReply, supportReplySubject } from '../../email/support-inbox.js';
import { channelKeyOf, type Channel } from '../inbound.js';
import { sendToChannel } from '../send.js';
import { sendViaBot } from './service.js';

function fail(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

// Hoisted helpers avoid circular-import TDZ when replyTargetsOf is reached via dynamic import.
function messengers(): readonly Channel[] {
  return ['telegram', 'max', 'whatsapp'];
}
/** Каналы, в которые можно ответить: мессенджеры и почта ящика поддержки. */
function replyableChannels(): readonly Channel[] {
  return ['telegram', 'max', 'whatsapp', 'email'];
}
function isEmailAddress(value: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

export interface ReplyTarget {
  channel: Channel;
  to: string;
  botId: number | null;
  /** С какого номера отвечать (Wazzup) или с какого ящика поддержки (почта). */
  via?: string;
  /** Тема письма клиента — ответ уходит «Re: …» с тегом обращения. */
  subject?: string;
  parentMailId?: number;
}

interface InboundRow {
  channel: unknown; external_id: unknown; bot_id: unknown; via?: unknown; from_email?: unknown; subject?: unknown; parent_mail_id?: unknown;
}

/**
 * Письмо: отвечаем на адрес отправителя с того ящика поддержки, куда оно
 * пришло. Письмо без ящика (вебхук, привязка адреса) — ответить не с чего.
 */
function emailTarget(row: InboundRow): ReplyTarget | null {
  const to = typeof row.from_email === 'string' ? row.from_email.trim().toLowerCase() : '';
  const via = typeof row.via === 'string' && /^\d+$/.test(row.via.trim()) ? row.via.trim() : '';
  if (!via || !isEmailAddress(to)) return null;
  const subject = typeof row.subject === 'string' && row.subject.trim() ? row.subject.trim() : undefined;
  const id = Number(row.parent_mail_id);
  return { channel: 'email', to, botId: null, via, ...(subject ? { subject } : {}),
    ...(Number.isSafeInteger(id) && id > 0 ? { parentMailId: id } : {}) };
}

/** Строка входящего сообщения → куда отвечать; null — отвечать некуда. */
export function targetFromInbound(row: InboundRow | null | undefined): ReplyTarget | null {
  const channel = channelKeyOf(row?.channel);
  if (channel === 'email' && row) return emailTarget(row);
  const to = row?.external_id != null ? String(row.external_id).trim() : '';
  if (!channel || !messengers().includes(channel) || !to) return null;
  const botId = Number(row?.bot_id);
  const via = typeof row?.via === 'string' && row.via.trim() ? row.via.trim() : undefined;
  return { channel, to, botId: Number.isSafeInteger(botId) && botId > 0 ? botId : null, ...(via ? { via } : {}) };
}

/** Последнее входящее сообщение для каждого обращения, одинаково для интерфейса и отправки. */
export async function replyTargetsOf(db: Db, recordIds: number[]) {
  const rows = (await db.query<InboundRow & { recordId: number; sourceActionId: number }>(
    `SELECT ids.id AS "recordId", a.id AS "sourceActionId", a.channel, a.external_id, a.payload->>'botId' AS bot_id, a.payload->>'via' AS via,
            a.payload->'from'->>'email' AS from_email, a.payload->>'subject' AS subject,
            a.payload->>'messageId' AS parent_mail_id
       FROM unnest($1::bigint[]) AS ids(id)
       CROSS JOIN LATERAL (
         SELECT id, channel, external_id, payload FROM record_actions
          WHERE record_id=ids.id AND direction='in' AND channel = ANY($2::text[]) AND external_id IS NOT NULL
            AND NOT is_deleted AND NOT is_hidden
          ORDER BY id DESC LIMIT 1
       ) a`,
    [recordIds, replyableChannels()],
  )).rows;
  return new Map(rows.map(row => [Number(row.recordId), {
    target: targetFromInbound(row), channel: row.channel, sourceActionId: Number(row.sourceActionId),
  }]));
}

export async function replyTargetOf(db: Db, recordId: number): Promise<ReplyTarget | null> {
  return (await replyTargetsOf(db, [recordId])).get(recordId)?.target ?? null;
}

export interface Delivered {
  channel: Channel;
  /**
   * Письмо в «Исходящих» ящика поддержки (email_messages.id) и его тема: ответ
   * письмом не отправлен сразу, его шлёт воркер почты. По id лента показывает,
   * ушло ли оно (helpdesk/delivery.ts). У мессенджеров — нет: там ответ уходит
   * сразу или падает ошибкой здесь же.
   */
  mail?: { messageId: number; subject: string };
}

/** Доставить текст клиенту; ошибка — с фразой для человека. */
export async function deliverToClient(target: ReplyTarget | null, text: string, recordId?: number, db: Db = pool): Promise<Delivered> {
  if (!target) throw fail(400, 'Обращение пришло не из мессенджера и не в ящик поддержки: ответить клиенту некуда');
  if (target.channel === 'email') {
    const subject = supportReplySubject(target.subject, recordId ?? 0);
    const messageId = await queueSupportReply(db, await accountId(), {
      imapAccountId: Number(target.via), to: target.to, text, subject,
      ...(target.parentMailId ? { parentMailId: target.parentMailId } : {}),
    });
    return { channel: target.channel, mail: { messageId, subject } };
  }
  if (target.botId) {
    await sendViaBot(target.botId, target.to, text, target.via);
  } else if (!(await sendToChannel(target.channel, target.to, text))) {
    throw fail(422, 'Сообщение не отправлено: канал не настроен для отправки. Проверьте раздел «Каналы».');
  }
  return { channel: target.channel };
}

/** Что запомнить в ленте об отправке: бот и письмо (для статуса доставки). */
export function deliveryPayload(target: ReplyTarget | null, delivered: Delivered | null): Record<string, unknown> {
  return {
    ...(target?.botId ? { botId: target.botId } : {}),
    ...(target?.via ? { via: target.via } : {}),
    ...(delivered?.mail ? { messageId: delivered.mail.messageId, subject: delivered.mail.subject } : {}),
  };
}

/** Ключ типа записи (для проверки права правки); null — записи нет. */
export async function recordTypeKey(recordId: number): Promise<string | null> {
  const row = (await pool.query(
    'SELECT ot.key FROM records r JOIN object_types ot ON ot.id = r.object_type_id WHERE r.id=$1', [recordId]
  )).rows[0] as { key: string } | undefined;
  return row?.key ?? null;
}

export interface ClientReply {
  id: number; createdAt: string; channel: Channel; text: string;
  /** Письмо поставлено в «Исходящие» и ещё не отправлено; у мессенджера — уже ушло. */
  delivery: 'queued' | 'sent';
}

/** Ответить клиенту из карточки обращения и записать ответ в ленту. */
export async function replyToClient(
  recordId: number, text: string, authorId: number, operationId?: string, sourceActionId?: number,
): Promise<ClientReply> {
  const exists = await pool.query('SELECT 1 FROM records WHERE id=$1 AND deleted_at IS NULL', [recordId]);
  if (!exists.rowCount) throw fail(404, 'Запись не найдена');
  // Письмо и действие фиксируются вместе. Одинаковый ключ повторного запроса
  // (в том числе после потерянного ответа HTTP) не создаёт вторую отправку.
  const currentTarget = async (db: Db) => {
    const source = (await replyTargetsOf(db, [recordId])).get(recordId);
    if ((operationId && source?.target?.channel !== 'email')
      || (sourceActionId != null && sourceActionId !== source?.sourceActionId)) {
      throw fail(409, 'Появилось другое входящее сообщение или изменился канал. Обновите обращение и проверьте ответ.');
    }
    return source?.target ?? null;
  };
  if (operationId) {
    return tx(async client => {
      await client.query('SELECT pg_advisory_xact_lock($1::int,hashtext($2))',
        [0x7265706c, `${recordId}:${authorId}:${operationId}`]);
      const prior = (await client.query<{ id: number; createdAt: string; text: string }>(
        `SELECT id, created_at AS "createdAt", text FROM record_actions
          WHERE record_id=$1 AND author_id=$2 AND direction='out' AND channel='email'
            AND payload->>'replyOperationId'=$3 ORDER BY id LIMIT 1`,
        [recordId, authorId, operationId])).rows[0];
      if (prior) {
        if (prior.text !== text) throw fail(409, 'Этот ответ уже поставлен в очередь с другим текстом');
        return { ...prior, channel: 'email', delivery: 'queued' };
      }
      return writeReply(client, recordId, await currentTarget(client), text, authorId, operationId);
    });
  }
  const target = await currentTarget(pool);
  if (target?.channel === 'email') return tx(client => writeReply(client, recordId, target, text, authorId));
  return writeReply(pool, recordId, target, text, authorId);
}

async function writeReply(
  db: Db, recordId: number, target: ReplyTarget | null, text: string, authorId: number, operationId?: string,
): Promise<ClientReply> {
  const delivered = await deliverToClient(target, text, recordId, db);
  const row = (await db.query(
    `INSERT INTO record_actions (record_id, author_id, type, direction, channel, external_id, text, payload)
     VALUES ($1,$2,'message','out',$3,$4,$5,$6)
     RETURNING id, created_at AS "createdAt"`,
    [recordId, authorId, delivered.channel, target!.to, text,
      JSON.stringify({ by: 'user', ...deliveryPayload(target, delivered), ...(operationId ? { replyOperationId: operationId } : {}) })]
  )).rows[0] as { id: number; createdAt: string };
  // Ответ мессенджером — к тому же договору или сделке, что и вопрос клиента (#292).
  // Ответ письмом привязывается как письмо, когда оно уйдёт.
  if (!delivered.mail) await autoLinkReply(Number(row.id), recordId);
  return { ...row, channel: delivered.channel, text, delivery: delivered.mail ? 'queued' : 'sent' };
}
