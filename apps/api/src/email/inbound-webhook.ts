import { createHash } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { tx } from '../db.js';
import { ingestInTransaction } from '../channels/inbound.js';
import { log } from '../logger.js';
import { inPrimaryAccount } from '../primary-account.js';
import { boundedArray, inboundEmailToSchema } from '../security/bounded-array.js';
import { appendInboundToRecord, resolveInboundTargetDecision, type InboundTarget } from './record-inbox.js';
import { queueAutoReply } from './auto-reply.js';
import { advertisingReason, isReplySubject } from './advertising.js';
import { classifyMail } from './classify.js';
import { isAutomatedMail, isBlockedSpamSender, isNotTicketCategory } from './support-inbox.js';

/**
 * Входящая почта от почтового шлюза (POST /api/inbound/email/webhook).
 *
 * Письмо на `{typeKey}-{id}@INBOX_DOMAIN`, на привязанный адрес или с тегом
 * записи в теме попадает в ленту этой записи (record_actions). Не нашлась
 * запись — омниканальный приём ingestInTransaction (контакт и обращение по from).
 * Подлинность подтверждает inboundGuard на маршруте; здесь — разбор и приём.
 */

const lg = log('mail-autoreply');

/** Пространство advisory-блокировок дедупликации входящего почтового вебхука («emwh»). */
const EMAIL_WEBHOOK_LOCK_SPACE = 0x656d7768;
const MESSAGE_ID_MAX_LEN = 500;
const WEBHOOK_FROM_NAME_MAX = 300;
const WEBHOOK_EMAIL_MAX = 320;
const WEBHOOK_SUBJECT_MAX = 1_000;
const WEBHOOK_TEXT_MAX = 500_000;
const WEBHOOK_HTML_MAX = 1_000_000;
const WEBHOOK_MESSAGE_ID_MAX = 2_000;
const WEBHOOK_HEADER_COUNT_MAX = 100;
const WEBHOOK_HEADER_KEY_MAX = 200;
const WEBHOOK_HEADER_VAL_MAX = 4_000;
const WEBHOOK_HEADER_VAL_ITEMS_MAX = 20;

const webhookHeaderKeySchema = z.string().min(1).max(WEBHOOK_HEADER_KEY_MAX);
const webhookHeaderStringSchema = z.string().max(WEBHOOK_HEADER_VAL_MAX);
const webhookHeaderArraySchema = boundedArray(webhookHeaderStringSchema, WEBHOOK_HEADER_VAL_ITEMS_MAX);
const webhookHeaderValueSchema: z.ZodType<string | number | boolean | string[]> = z.any().superRefine((value, ctx) => {
  if (typeof value === 'number' || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    const parsed = webhookHeaderStringSchema.safeParse(value);
    if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
    return;
  }
  if (Array.isArray(value)) {
    const parsed = webhookHeaderArraySchema.safeParse(value);
    if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
    return;
  }
  ctx.addIssue({ code: 'invalid_type', expected: 'string' });
});

const webhookHeadersSchema: z.ZodType<Record<string, string | number | boolean | string[]>> = z.any().superRefine((value, ctx) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    ctx.addIssue({ code: 'invalid_type', expected: 'record' });
    return;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > WEBHOOK_HEADER_COUNT_MAX) {
    ctx.addIssue({ code: 'custom', message: `не больше ${WEBHOOK_HEADER_COUNT_MAX} заголовков` });
    return;
  }
  for (const [k, v] of entries) {
    const parsedKey = webhookHeaderKeySchema.safeParse(k);
    if (!parsedKey.success) {
      for (const issue of parsedKey.error.issues) ctx.addIssue({ ...issue, path: [k] });
      return;
    }
    const parsedVal = webhookHeaderValueSchema.safeParse(v);
    if (!parsedVal.success) {
      for (const issue of parsedVal.error.issues) ctx.addIssue({ ...issue, path: [k, ...(issue.path ?? [])] });
      return;
    }
  }
});

export const emailWebhookSchema = z.object({
  from: z.object({
    name: z.string().max(WEBHOOK_FROM_NAME_MAX).optional(),
    email: z.string().email().max(WEBHOOK_EMAIL_MAX),
  }),
  to: inboundEmailToSchema,
  subject: z.string().max(WEBHOOK_SUBJECT_MAX).optional(),
  text: z.string().min(1).max(WEBHOOK_TEXT_MAX),
  html: z.string().max(WEBHOOK_HTML_MAX).optional(),
  messageId: z.string().max(WEBHOOK_MESSAGE_ID_MAX).optional(),
  headers: webhookHeadersSchema.optional(),
});
export type EmailWebhookBody = z.infer<typeof emailWebhookSchema>;

export type EmailRouting =
  | { routed: 'record'; recordId: number; actionId: number }
  | { routed: 'contact'; recordId: number; actionId: number }
  | { routed: 'ignored'; reason: string };

/**
 * Нормализовать Message-ID письма к каноническому виду `<id>` в нижнем регистре.
 * Используется как external_id и ключ дедупликации повторных доставок шлюза (#470).
 * Чрезмерно длинный Message-ID (> 500 символов) хэшируется через SHA-256, чтобы
 * разные письма с общим префиксом не склеивались при усечении.
 */
export function normalizeMessageId(raw: unknown): string | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== 'string') return null;
  const angle = /<([^<>\s]+)>/u.exec(val);
  const inner = (angle ? angle[1]! : val.trim().replace(/^<+|>+$/g, '').trim()).replace(/\s+/g, '');
  if (!inner) return null;
  const canonical = `<${inner.toLowerCase()}>`;
  if (canonical.length <= MESSAGE_ID_MAX_LEN) return canonical;
  const digest = createHash('sha256').update(canonical).digest('hex');
  return `<sha256:${digest}>`;
}

/**
 * Проверить под 64-битной транзакционной advisory-блокировкой, не было ли письмо
 * с таким Message-ID уже принято (в указанную запись или в аккаунте целиком).
 */
async function isDuplicateWebhookEmail(
  client: pg.PoolClient,
  acc: number,
  messageId: string,
  recordId?: number,
): Promise<boolean> {
  const lockKey = recordId != null
    ? `email-webhook:${acc}:record:${recordId}:${messageId}`
    : `email-webhook:${acc}:${messageId}`;
  await client.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, $2::bigint))',
    [lockKey, EMAIL_WEBHOOK_LOCK_SPACE],
  );
  if (recordId != null) {
    const existing = await client.query(
      `SELECT a.id FROM record_actions a
         JOIN records r ON r.id = a.record_id
        WHERE r.account_id = $1 AND a.record_id = $3
          AND r.deleted_at IS NULL AND NOT a.is_deleted
          AND a.channel = 'email' AND a.direction = 'in'
          AND a.external_id IS NOT NULL AND lower(btrim(a.external_id)) = $2
        LIMIT 1`,
      [acc, messageId, recordId],
    );
    return existing.rows.length > 0;
  }
  const existing = await client.query(
    `SELECT a.id FROM record_actions a
       JOIN records r ON r.id = a.record_id
      WHERE r.account_id = $1
        AND r.deleted_at IS NULL AND NOT a.is_deleted
        AND a.channel = 'email' AND a.direction = 'in'
        AND a.external_id IS NOT NULL AND lower(btrim(a.external_id)) = $2
      LIMIT 1`,
    [acc, messageId],
  );
  return existing.rows.length > 0;
}

/**
 * Принять письмо шлюза.
 *
 * Было: маршрут звал accountId() и приём напрямую — без контекста аккаунта.
 * На боевом это 500 на любое валидное письмо (RLS без контекста не находит
 * даже сам аккаунт). Стало: тело разбирается до базы, а вся работа идёт в
 * контексте основного аккаунта — как у вебхуков мессенджеров.
 */
export async function receiveInboundEmail(raw: unknown): Promise<EmailRouting> {
  const body = emailWebhookSchema.parse(raw);
  return inPrimaryAccount((acc) => routeEmail(acc, body));
}

/** Для каждого адреса получателя пробуем найти запись; отказ белого списка прерывает обработку. */
async function routeEmail(acc: number, body: EmailWebhookBody): Promise<EmailRouting> {
  const headers = new Map<string, unknown>(
    Object.entries(body.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const normalizedMessageId = normalizeMessageId(body.messageId) ?? normalizeMessageId(headers.get('message-id'));

  const recipients = (Array.isArray(body.to) ? body.to : [body.to]).filter((a) => a.trim());
  let matchedTarget: InboundTarget | null = null;
  for (const addr of recipients) {
    // Отправитель нужен привязке: её белый список решает, пускать ли письмо.
    // При отказе по любому получателю немедленно прекращаем обработку (#638).
    const decision = await resolveInboundTargetDecision(addr, body.subject, body.from.email);
    if (decision.status === 'rejected') {
      lg.info({ from: body.from.email, to: addr, reason: 'binding_sender_rejected' }, 'вебхук: отправитель отклонён белым списком привязки');
      return { routed: 'ignored', reason: 'binding_sender_rejected' };
    }
    if (decision.status === 'matched' && !matchedTarget) {
      matchedTarget = decision.target;
    }
  }
  if (matchedTarget) {
    // Fallback по тегу [#N] в теме не должен пропускать заблокированного спам-отправителя (#470).
    if (matchedTarget.source === 'subject_tag') {
      const blocked = await tx((client) => isBlockedSpamSender(client, acc, body.from.email));
      if (blocked) {
        lg.info({ from: body.from.email, recordId: matchedTarget.recordId, reason: 'spam_sender' }, 'вебхук: спам-отправитель не может дописывать в запись по тегу [#N]');
        return { routed: 'ignored', reason: 'spam_sender' };
      }
    }
    return appendToRecord(acc, matchedTarget, body, normalizedMessageId);
  }
  // Обычный адрес → проверяем автоответы, рассылки, сервисные/соцсетевые уведомления
  // и спам-признаки до создания нового обращения (чтобы вебхук не обходил фильтр).
  const subject = body.subject ?? '';
  if (isAutomatedMail(body.from.email, headers, subject)) {
    lg.info({ from: body.from.email, reason: 'automated' }, 'вебхук: автоматическое письмо не стало обращением');
    return { routed: 'ignored', reason: 'automated' };
  }
  const isReply = isReplySubject(subject) || headers.has('in-reply-to');
  if (!isReply) {
    const category = classifyMail(body.from.email, subject, {
      listUnsubscribe: headers.has('list-unsubscribe'),
      bulk: /bulk|list|junk/i.test(String(headers.get('precedence') ?? '')),
    });
    if (isNotTicketCategory(category)) {
      lg.info({ from: body.from.email, category }, 'вебхук: письмо категории не стало обращением');
      return { routed: 'ignored', reason: `category:${category}` };
    }
    const adReason = advertisingReason(subject, body.text, body.html);
    if (adReason) {
      lg.info({ from: body.from.email, reason: adReason }, 'вебхук: рекламное/спам-письмо не стало обращением');
      return { routed: 'ignored', reason: adReason };
    }
  }

  // Обычный адрес → дедупликация по Message-ID, проверка спам-отправителя и
  // омниканальный приём в одной транзакции под advisory-блокировкой (#470).
  const externalId = normalizedMessageId ?? `email-webhook-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return tx(async (client): Promise<EmailRouting> => {
    if (normalizedMessageId != null && (await isDuplicateWebhookEmail(client, acc, normalizedMessageId))) {
      lg.info({ from: body.from.email, messageId: normalizedMessageId }, 'вебхук: повторная доставка письма пропущена');
      return { routed: 'ignored', reason: 'duplicate' };
    }
    if (await isBlockedSpamSender(client, acc, body.from.email)) {
      lg.info({ from: body.from.email, reason: 'spam_sender' }, 'вебхук: отправитель закрыт как спам, обращение не создано');
      return { routed: 'ignored', reason: 'spam_sender' };
    }
    const result = await ingestInTransaction(client, acc, {
      channel: 'email',
      externalId,
      from: { name: body.from.name, email: body.from.email },
      subject: body.subject,
      text: body.text,
    });
    return { routed: 'contact', recordId: result.recordId, actionId: result.actionId };
  });
}

async function appendToRecord(
  acc: number, target: InboundTarget, body: EmailWebhookBody, messageId: string | null,
): Promise<EmailRouting> {
  const actionId = await tx(async (client) => {
    if (messageId != null && (await isDuplicateWebhookEmail(client, acc, messageId, target.recordId))) {
      return null;
    }
    return appendInboundToRecord(client, acc, target.recordId, {
      subject: body.subject,
      text: body.text,
      from: body.from,
    }, {
      asComment: target.asComment === true,
      ...(messageId != null ? { externalId: messageId } : {}),
      ...(target.source ? { source: target.source } : {}),
    });
  });
  if (actionId == null) {
    lg.info({ recordId: target.recordId, messageId }, 'вебхук: повторная доставка письма в запись пропущена');
    return { routed: 'ignored', reason: 'duplicate' };
  }
  // Авто-ответ привязки — после приёма и best-effort: письмо уже в ленте,
  // и сбой ответа не должен превращаться в потерю входящего.
  if (target.autoReply) {
    const skipped = await queueAutoReply({
      bindingId: target.autoReply.bindingId,
      bindingAddress: target.autoReply.bindingAddress,
      sender: body.from.email,
      incomingSubject: body.subject,
      config: target.autoReply.config,
    });
    if (skipped) lg.info({ recordId: target.recordId, skipped }, 'авто-ответ не отправлен');
  }
  return { routed: 'record', recordId: target.recordId, actionId };
}
