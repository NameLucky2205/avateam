// Личный автоответ («Меня нет на месте») — настройки почты → «Автоответ».
//
// Было (QA-аудит почты 16.10.2026, M7): вкладка писала «Автоответ активен»,
// но на входящие никто не отвечал — настройка нигде не читалась.
//
// Стало: при приёме письма во «Входящие» (insertInbound) проверяем настройки
// ящика и ставим ответ в «Исходящие» — его шлёт тот же воркер, что и всю
// почту, с того ящика, на который пришло письмо.
//
// Те же два правила, что у автоответа привязок (auto-reply.ts):
//   1. ОДНОКРАТНОСТЬ — одному отправителю не чаще раза в сутки
//      (email_personal_auto_replies), иначе два автоответчика разгоняются в
//      бесконечную переписку;
//   2. не роботам — рассылкам, уведомлениям о недоставке, другим
//      автоответам и самому себе не отвечаем.

import { zonedParts } from '@avateam/shared';
import { bypassQuery } from '../db.js';
import { log } from '../logger.js';
import { isAutomatedMail } from './support-inbox.js';
import { isNoReplyAddress, normalizeAddress } from './contact-link.js';
import { ownerTimezone } from './owner-timezone.js';

const lg = log('mail-personal-autoreply');

/** Окно тишины: одному отправителю — не чаще раза в сутки (как у привязок). */
const QUIET_HOURS = 24;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Настройки автоответа из email_mailboxes.settings. */
export interface AutoReplySettings {
  enabled: boolean;
  from: string | null;   // 'ГГГГ-ММ-ДД' включительно, по поясу сотрудника
  to: string | null;     // 'ГГГГ-ММ-ДД' включительно
  subject: string;
  text: string;
}

/** Сырой JSONB настроек → настройки автоответа (битое — «выключено»). */
export function autoReplySettingsOf(raw: unknown): AutoReplySettings {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const date = (v: unknown): string | null => (typeof v === 'string' && DATE_RE.test(v) ? v : null);
  return {
    enabled: src.autoReplyEnabled === true,
    from: date(src.autoReplyFrom),
    to: date(src.autoReplyTo),
    subject: typeof src.autoReplySubject === 'string' ? src.autoReplySubject.trim() : '',
    text: typeof src.autoReplyText === 'string' ? src.autoReplyText.trim() : '',
  };
}

/** Сегодня по поясу сотрудника попадает в период автоответа. */
export function withinAutoReplyPeriod(s: AutoReplySettings, now: Date, timeZone: string): boolean {
  const p = zonedParts(now, timeZone);
  const today = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  if (s.from && today < s.from) return false;
  if (s.to && today > s.to) return false;
  return true;
}

export interface IncomingForAutoReply {
  fromEmail: string;
  subject: string;
  headers: ReadonlyMap<string, unknown>;
  /** Адрес ящика, на который пришло письмо (с него и ответим). */
  boxAddress: string;
}

/**
 * Почему отвечать не надо — или null, если надо. Чистая функция: решение
 * проверяется тестами без базы.
 */
export function autoReplySkipReason(
  s: AutoReplySettings, mail: IncomingForAutoReply, now: Date, timeZone: string,
): string | null {
  if (!s.enabled) return 'выключен';
  if (!s.text) return 'нет текста';
  if (!withinAutoReplyPeriod(s, now, timeZone)) return 'вне периода';
  const sender = normalizeAddress(mail.fromEmail);
  if (!sender || isNoReplyAddress(sender)) return 'служебный адрес';
  if (sender === normalizeAddress(mail.boxAddress)) return 'письмо от самого себя';
  if (isAutomatedMail(sender, mail.headers, mail.subject)) return 'рассылка или автоответ';
  return null;
}

/** Тема ответа: своя, либо «Re: <тема входящего>». */
export function autoReplySubject(own: string, incoming: string): string {
  if (own) return own;
  const base = incoming.trim();
  if (!base) return 'Автоответ';
  return /^re:/i.test(base) ? base : `Re: ${base}`;
}

/** Занять окно тишины для пары (ящик, отправитель). false — недавно уже отвечали. */
async function claimQuietWindow(mailboxId: number, sender: string): Promise<boolean> {
  const res = await bypassQuery(
    `INSERT INTO email_personal_auto_replies (mailbox_id, sender, sent_at)
     VALUES ($1, $2, now())
     ON CONFLICT (mailbox_id, sender) DO UPDATE SET sent_at = now()
      WHERE email_personal_auto_replies.sent_at < now() - make_interval(hours => $3)
     RETURNING sender`,
    [mailboxId, sender, QUIET_HOURS]
  );
  return (res.rowCount ?? 0) > 0;
}

export interface AutoReplyTarget {
  accountId: number;
  userId: number;
  mailboxId: number;
  imapAccountId: number;
  /** Входящее письмо, на которое отвечаем, и его ветка. */
  inReplyTo: number;
  threadId: string;
}

/**
 * Ответить автоответом, если он включён и письмо того заслуживает. Ошибки
 * наружу не бросаются: приём письма важнее ответа на него.
 */
export async function maybeAutoReply(target: AutoReplyTarget, mail: IncomingForAutoReply): Promise<void> {
  try {
    const box = (await bypassQuery(
      `SELECT settings, display_name AS "displayName" FROM email_mailboxes WHERE id = $1 AND account_id = $2`,
      [target.mailboxId, target.accountId]
    )).rows[0] as { settings: unknown; displayName: string | null } | undefined;
    const settings = autoReplySettingsOf(box?.settings);
    if (!settings.enabled) return;

    const reason = autoReplySkipReason(settings, mail, new Date(), await ownerTimezone(target.userId));
    if (reason) return;
    const sender = normalizeAddress(mail.fromEmail);
    if (!(await claimQuietWindow(target.mailboxId, sender))) return;

    await bypassQuery(
      `INSERT INTO email_messages
         (account_id, mailbox_id, folder, direction, from_name, from_email, to_addrs, cc_addrs, bcc_addrs,
          subject, body_text, is_read, imap_account_id, source_address, in_reply_to, thread_id,
          auto_submitted, next_send_at)
       VALUES ($1, $2, 'outbox', 'out', $3, $4, $5::jsonb, '[]'::jsonb, '[]'::jsonb,
               $6, $7, TRUE, $8, $4, $9, $10, TRUE, now())`,
      [target.accountId, target.mailboxId, box?.displayName ?? null, mail.boxAddress,
       JSON.stringify([{ name: null, email: sender }]),
       autoReplySubject(settings.subject, mail.subject), settings.text,
       target.imapAccountId, target.inReplyTo, target.threadId]
    );
  } catch (err) {
    lg.error({ err, mailboxId: target.mailboxId }, 'автоответ не поставлен в очередь');
  }
}
