// Авто-ответ email-привязки.
//
// Письмо, пришедшее на адрес привязки, может получить автоматический ответ —
// «обращение принято». Текст пишет администратор: сочинять его за него значит
// говорить от лица компании то, чего она не говорила.
//
// Два свойства, без которых такую штуку включать нельзя:
//
//   1. ОДНОКРАТНОСТЬ. Два робота, отвечающие друг другу, разгоняются в
//      бесконечную переписку за минуты. Помним, кому привязка уже отвечала
//      (email_binding_auto_replies), и молчим, пока не пройдёт окно тишины.
//   2. НЕ САМОМУ СЕБЕ. Ответ на собственный адрес — гарантированная петля,
//      даже если окно тишины кто-то однажды сократит до нуля.
//
// Ответ ставится в «Исходящие» и уходит тем же фоновым воркером, что и обычная
// почта: синхронная отправка вешала бы приём входящего на таймаут SMTP.

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { log } from '../logger.js';
import { mailboxIdForAddress, normalizeAddress, type AutoReplyConfig } from './bindings.js';

const lg = log('mail-autoreply');

/** Окно тишины: одному отправителю привязка отвечает не чаще раза в сутки. */
const QUIET_HOURS = 24;

export interface AutoReplyRequest {
  bindingId: number;
  /** Адрес привязки — он же адрес отправителя ответа. */
  bindingAddress: string;
  /** Кому отвечаем (адрес отправителя входящего письма). */
  sender: string;
  /** Тема входящего — из неё складывается «Re: …», если своя тема не задана. */
  incomingSubject?: string;
  config: AutoReplyConfig;
}

/**
 * Поставить авто-ответ в очередь. Возвращает причину отказа (для лога) либо
 * null, если ответ поставлен.
 *
 * Ошибки наружу не бросаются: приём письма важнее ответа на него, и сбой
 * авто-ответа не должен уронить маршрутизацию входящего.
 */
export async function queueAutoReply(req: AutoReplyRequest): Promise<string | null> {
  const to = normalizeAddress(req.sender);
  const from = normalizeAddress(req.bindingAddress);
  if (!to) return 'нет адреса отправителя';
  if (to === from) return 'письмо от самого себя';

  try {
    const mailboxId = await mailboxIdForAddress(from);
    if (mailboxId == null) return 'у адреса привязки нет почтового ящика';
    if (!(await claimQuietWindow(req.bindingId, to))) return 'уже отвечали недавно';

    await enqueue(mailboxId, to, subjectOf(req), req.config.text);
    return null;
  } catch (err) {
    lg.error({ err, bindingId: req.bindingId }, 'не удалось поставить авто-ответ');
    return 'ошибка постановки в очередь';
  }
}

/** Тема ответа: своя, либо «Re: <тема входящего>». */
function subjectOf(req: AutoReplyRequest): string {
  const own = req.config.subject?.trim();
  if (own) return own;
  const incoming = req.incomingSubject?.trim();
  if (!incoming) return 'Ваше обращение принято';
  return /^re:/i.test(incoming) ? incoming : `Re: ${incoming}`;
}

/**
 * Занять окно тишины для пары (привязка, отправитель). true — окно занято нами,
 * можно отвечать; false — этому адресу недавно уже отвечали.
 *
 * Занятие атомарное (UPSERT с условием по времени): два письма, пришедшие
 * одновременно, не породят двух ответов.
 */
async function claimQuietWindow(bindingId: number, sender: string): Promise<boolean> {
  const res = await pool.query(
    `INSERT INTO email_binding_auto_replies (binding_id, sender, sent_at)
     VALUES ($1, $2, now())
     ON CONFLICT (binding_id, sender) DO UPDATE SET sent_at = now()
      WHERE email_binding_auto_replies.sent_at < now() - make_interval(hours => $3)
     RETURNING sender`,
    [bindingId, sender, QUIET_HOURS]
  );
  return (res.rowCount ?? 0) > 0;
}

/** Положить письмо в «Исходящие» — дальше его берёт обычный воркер отправки. */
async function enqueue(
  mailboxId: number, to: string, subject: string, text: string
): Promise<void> {
  const acc = await accountId();
  await pool.query(
    `INSERT INTO email_messages
       (account_id, mailbox_id, folder, direction, from_name, from_email,
        to_addrs, cc_addrs, bcc_addrs, subject, body_text, is_read, auto_submitted, next_send_at)
     SELECT $1, mb.id, 'outbox', 'out', mb.display_name, mb.email_address,
            $3::jsonb, '[]'::jsonb, '[]'::jsonb, $4, $5, TRUE, TRUE, now()
       FROM email_mailboxes mb
      WHERE mb.id = $2 AND mb.account_id = $1`,
    [acc, mailboxId, JSON.stringify([{ email: to }]), subject, text]
  );
}
