// Отправка письма через Microsoft Graph (HTTPS), а не SMTP.
//
// Зачем: хостинги массово блокируют исходящие 25/465/587 (защита от спама) —
// SMTP-отправка с сервера просто виснет. Graph ходит по 443 и работает всегда,
// когда ящик подключён через «Войти через Microsoft» (есть OAuth-токен).
//
// Используется как запасной путь: если у ящика есть OAuth-токен Microsoft —
// шлём через Graph; иначе обычный SMTP.

import { randomUUID } from 'node:crypto';
import { bypassQuery } from '../db.js';
import { log } from '../logger.js';
import { graphAccessTokenFor } from './mail-oauth.js';
import { fetchWithTimeout } from '../http/fetch-timeout.js';
import type { MailAttachmentOpts, MailSendOpts } from './provider.js';
import { t } from '@avateam/shared';

const GRAPH_ME = 'https://graph.microsoft.com/v1.0/me';
const GRAPH_MESSAGES = `${GRAPH_ME}/messages`;

/*
 * Graph принимает вложение обычным запросом только до 3 МБ; крупнее — через
 * сессию загрузки кусками. Кусок кратен 320 КиБ — так требует Graph.
 */
const GRAPH_INLINE_ATTACHMENT_MAX = 3 * 1024 * 1024;
const GRAPH_UPLOAD_CHUNK = 12 * 320 * 1024;

/*
 * Пределы ожидания Graph. Без них зависший Graph держал письмо в очереди
 * отправки и обработчик запроса до ~5 минут. Кусок вложения (~3,75 МБ) щедрее.
 */
const GRAPH_TIMEOUT_MS = 30_000;
const GRAPH_UPLOAD_TIMEOUT_MS = 60_000;

/** id IMAP-якоря OAuth-ящика Microsoft для адреса отправителя (или null). */
export async function microsoftAnchorFor(accountId: number, userId: number, fromEmail: string): Promise<number | null> {
  const row = (await bypassQuery(
    `SELECT id FROM email_imap_accounts
      WHERE account_id=$1 AND user_id=$2 AND auth_type='oauth' AND oauth_provider='microsoft'
        AND lower(imap_user) = lower($3)
      LIMIT 1`,
    [accountId, userId, fromEmail]
  )).rows[0] as { id: number } | undefined;
  return row?.id ?? null;
}

interface GraphRecipient { emailAddress: { address: string } }

function recipients(list: readonly string[] | undefined): GraphRecipient[] {
  return (list ?? []).filter(Boolean).map((address) => ({ emailAddress: { address } }));
}

/** Запрос к Graph с токеном; не-2xx → понятная ошибка с началом ответа. */
async function graph(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetchWithTimeout(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> | undefined) },
  }, { timeoutMs: GRAPH_TIMEOUT_MS, what: 'Microsoft Graph' });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    // HTTP 5xx и таймаут шлюза не гарантируют, что /send не был принят.
    const error = new Error(`Microsoft Graph: HTTP ${res.status} ${text.slice(0, 200)}`);
    if (res.status >= 400 && res.status < 500 && res.status !== 408) {
      throw Object.assign(error, { responseCode: res.status });
    }
    throw error;
  }
  return res;
}

/** Вложения письма: .ics-приглашение Graph принимает только файлом. */
function attachmentsOf(opts: MailSendOpts): MailAttachmentOpts[] {
  const list = [...(opts.attachments ?? [])];
  if (opts.icalEvent && !list.some((a) => (a.contentType ?? '').startsWith('text/calendar'))) {
    list.push({
      filename: 'invite.ics',
      contentType: `text/calendar; charset=utf-8; method=${opts.icalEvent.method}`,
      content: opts.icalEvent.content,
    });
  }
  return list;
}

/** Содержимое письма в форме Graph (без вложений — их добавляем отдельно). */
function messageBody(opts: MailSendOpts): Record<string, unknown> {
  return {
    subject: opts.subject,
    body: opts.html
      ? { contentType: 'HTML', content: opts.html }
      : { contentType: 'Text', content: opts.text },
    toRecipients: recipients(opts.to),
    ccRecipients: recipients(opts.cc),
    bccRecipients: recipients(opts.bcc),
    ...(opts.readReceiptTo ? { isReadReceiptRequested: true } : {}),
    // Свои заголовки Graph принимает только вида x-…: Auto-Submitted не задать,
    // но Exchange и Outlook понимают X-Auto-Response-Suppress.
    ...(opts.autoSubmitted
      ? { internetMessageHeaders: [{ name: 'X-Auto-Response-Suppress', value: 'All' }] }
      : {}),
  };
}

/**
 * Письмо, на которое отвечаем, в ящике Microsoft — по его Message-ID.
 *
 * Graph не даёт выставить In-Reply-To руками (свои заголовки — только x-…),
 * зато createReply у найденного письма сам проставляет In-Reply-To и
 * References. Не нашли (письмо пришло на другой ящик) — null, отправим обычным
 * письмом.
 */
async function findOriginal(token: string, internetMessageId: string): Promise<string | null> {
  const filter = `internetMessageId eq '${internetMessageId.replace(/'/g, "''")}'`;
  const url = `${GRAPH_MESSAGES}?$filter=${encodeURIComponent(filter)}&$select=id&$top=1`;
  try {
    const found = (await (await graph(token, url)).json()) as { value?: Array<{ id?: string }> };
    return found.value?.[0]?.id ?? null;
  } catch {
    return null;
  }
}

/** Черновик: ответ в переписку (createReply), либо новое письмо. */
async function createDraft(token: string, opts: MailSendOpts): Promise<{ id: string; internetMessageId?: string }> {
  const json = { 'Content-Type': 'application/json' };
  const originalId = opts.inReplyTo ? await findOriginal(token, opts.inReplyTo) : null;
  if (originalId) {
    const reply = (await (await graph(token, `${GRAPH_MESSAGES}/${encodeURIComponent(originalId)}/createReply`, {
      method: 'POST', headers: json, body: '{}',
    })).json()) as { id?: string; internetMessageId?: string };
    if (!reply.id) throw new Error('Microsoft Graph: ответ создан без идентификатора');
    // Тело, получатели и тема — наши: в них уже есть цитата, собранная композером.
    await graph(token, `${GRAPH_MESSAGES}/${encodeURIComponent(reply.id)}`, {
      method: 'PATCH', headers: json, body: JSON.stringify(messageBody(opts)),
    });
    return { id: reply.id, ...(reply.internetMessageId ? { internetMessageId: reply.internetMessageId } : {}) };
  }
  const created = (await (await graph(token, GRAPH_MESSAGES, {
    method: 'POST', headers: json, body: JSON.stringify(messageBody(opts)),
  })).json()) as { id?: string; internetMessageId?: string };
  if (!created.id) throw new Error('Microsoft Graph: черновик создан без идентификатора');
  return { id: created.id, ...(created.internetMessageId ? { internetMessageId: created.internetMessageId } : {}) };
}

/** Приложить файл к черновику: мелкий — одним запросом, крупный — кусками. */
async function addAttachment(token: string, draftId: string, a: MailAttachmentOpts): Promise<void> {
  const content = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content);
  const contentType = a.contentType ?? 'application/octet-stream';
  const base = `${GRAPH_MESSAGES}/${encodeURIComponent(draftId)}/attachments`;
  if (content.length <= GRAPH_INLINE_ATTACHMENT_MAX) {
    await graph(token, base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: a.filename, contentType, contentBytes: content.toString('base64'),
        ...(a.cid ? { contentId: a.cid, isInline: true } : {}),
      }),
    });
    return;
  }
  const session = (await (await graph(token, `${base}/createUploadSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ AttachmentItem: {
      attachmentType: 'file', name: a.filename, size: content.length, contentType,
      ...(a.cid ? { contentId: a.cid, isInline: true } : {}),
    } }),
  })).json()) as { uploadUrl?: string };
  if (!session.uploadUrl) throw new Error(t('Microsoft Graph: не удалось начать загрузку «{v0}»', { v0: a.filename }));
  for (let start = 0; start < content.length; start += GRAPH_UPLOAD_CHUNK) {
    const chunk = content.subarray(start, Math.min(start + GRAPH_UPLOAD_CHUNK, content.length));
    // Адрес сессии уже подписан — токен туда не передаём.
    const res = await fetchWithTimeout(session.uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': String(chunk.length),
        'Content-Range': `bytes ${start}-${start + chunk.length - 1}/${content.length}`,
      },
      body: new Uint8Array(chunk),
    }, { timeoutMs: GRAPH_UPLOAD_TIMEOUT_MS, what: `Microsoft Graph: загрузка «${a.filename}»` });
    if (!res.ok) throw new Error(t('Microsoft Graph: загрузка «{v0}» прервалась (HTTP {v1})', { v0: a.filename, v1: res.status }));
  }
}

/** Отправить письмо через Graph. anchorId — id OAuth-ящика (для получения токена). */
export async function sendViaGraph(anchorId: number, opts: MailSendOpts, beforeSend?: (mid: string) => Promise<void>): Promise<{ messageId: string }> {
  const token = await graphAccessTokenFor(anchorId);

  // Отправляем в два шага: создаём черновик и лишь потом шлём. Это нужно ради
  // настоящего Message-ID: /me/sendMail его не возвращает, а без него ответ
  // собеседника не приклеится к переписке (склейка идёт по In-Reply-To).
  const draft = await createDraft(token, opts);
  for (const a of attachmentsOf(opts)) await addAttachment(token, draft.id, a);
  // Ответ на создание черновика бывает без internetMessageId — спросим явно,
  // пока черновик ещё на месте. Без него копия из Sent Items, которую забирает
  // приём «Отправленных», не узналась бы как это же письмо (#60721).
  const internetMessageId = draft.internetMessageId ?? await draftMessageId(token, draft.id);

  const messageId = internetMessageId ?? `<${randomUUID()}@avateam.local>`;
  await beforeSend?.(messageId);
  await graph(token, `${GRAPH_MESSAGES}/${encodeURIComponent(draft.id)}/send`, {
    method: 'POST', headers: { 'Content-Length': '0' },
  });

  // internetMessageId выдаёт Exchange при создании черновика — это тот же адрес,
  // на который сошлётся In-Reply-To ответа. Запасной вариант должен быть хотя бы
  // уникальным, иначе два письма в одну миллисекунду слиплись бы в один тред.
  return { messageId };
}

/** internetMessageId черновика; null — Graph его не отдал. */
async function draftMessageId(token: string, draftId: string): Promise<string | null> {
  try {
    const url = `${GRAPH_MESSAGES}/${encodeURIComponent(draftId)}?$select=internetMessageId`;
    const found = (await (await graph(token, url)).json()) as { internetMessageId?: string };
    return found.internetMessageId ?? null;
  } catch (err) {
    // Не узнали — отправим всё равно: письмо важнее склейки с копией.
    log('mail-outbox').warn({ err }, 'Microsoft Graph не отдал Message-ID черновика');
    return null;
  }
}
