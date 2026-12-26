import { z } from 'zod';
import { tx } from '../db.js';
import { ingestInbound } from '../channels/inbound.js';
import { log } from '../logger.js';
import { inPrimaryAccount } from '../primary-account.js';
import { inboundEmailToSchema } from '../security/bounded-array.js';
import { appendInboundToRecord, resolveInboundTarget, type InboundTarget } from './record-inbox.js';
import { queueAutoReply } from './auto-reply.js';
import { advertisingReason, isReplySubject } from './advertising.js';
import { classifyMail } from './classify.js';
import { isAutomatedMail, isNotTicketCategory } from './support-inbox.js';

/**
 * Входящая почта от почтового шлюза (POST /api/inbound/email/webhook).
 *
 * Письмо на `{typeKey}-{id}@INBOX_DOMAIN`, на привязанный адрес или с тегом
 * записи в теме попадает в ленту этой записи (record_actions). Не нашлась
 * запись — омниканальный приём ingestInbound (контакт и обращение по from).
 * Подлинность подтверждает inboundGuard на маршруте; здесь — разбор и приём.
 */

const lg = log('mail-autoreply');

export const emailWebhookSchema = z.object({
  from: z.object({ name: z.string().optional(), email: z.string().email() }),
  to: inboundEmailToSchema,
  subject: z.string().optional(),
  text: z.string().min(1),
  html: z.string().optional(),
  headers: z.record(z.string(), z.unknown()).optional(),
});
export type EmailWebhookBody = z.infer<typeof emailWebhookSchema>;

export type EmailRouting =
  | { routed: 'record'; recordId: number; actionId: number }
  | { routed: 'contact'; recordId: number; actionId: number }
  | { routed: 'ignored'; reason: string };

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

/** Для каждого адреса получателя пробуем найти запись; первый матч выигрывает. */
async function routeEmail(acc: number, body: EmailWebhookBody): Promise<EmailRouting> {
  const recipients = (Array.isArray(body.to) ? body.to : [body.to]).filter((a) => a.trim());
  for (const addr of recipients) {
    // Отправитель нужен привязке: её белый список решает, пускать ли письмо.
    const target = await resolveInboundTarget(addr, body.subject, body.from.email);
    if (target) return appendToRecord(acc, target, body);
  }
  // Обычный адрес → проверяем автоответы, рассылки, сервисные/соцсетевые уведомления
  // и спам-признаки до создания нового обращения (чтобы вебхук не обходил фильтр).
  const subject = body.subject ?? '';
  const headers = new Map<string, unknown>(
    Object.entries(body.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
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

  // Обычный адрес → омниканальный приём (контакт и обращение по from).
  const result = await ingestInbound({
    channel: 'email',
    externalId: `email-webhook-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    from: { name: body.from.name, email: body.from.email },
    subject: body.subject,
    text: body.text,
  });
  return { routed: 'contact', recordId: result.recordId, actionId: result.actionId };
}

async function appendToRecord(acc: number, target: InboundTarget, body: EmailWebhookBody): Promise<EmailRouting> {
  const actionId = await tx((client) => appendInboundToRecord(client, acc, target.recordId, {
    subject: body.subject,
    text: body.text,
    from: body.from,
  }, { asComment: target.asComment === true }));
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
