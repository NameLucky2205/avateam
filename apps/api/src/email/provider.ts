// Подключаемый почтовый провайдер (отправка). По образцу ai/provider.ts:
// если SMTP_HOST задан — РЕАЛЬНЫЙ SMTP через nodemailer, в тестах — офлайн-мок.
// sendMessage() в model.ts берёт messageId из результата send().

import { randomBytes } from 'node:crypto';
// С 10-й версии nodemailer сам несёт типы (переписан на TypeScript), и
// пространства имён `nodemailer.*` из @types/nodemailer больше нет.
import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import { assertPublicHost } from '../security/outbound-http.js';

/** Вложение письма: файл из композера, пересылаемый файл или .ics-приглашение. */
export interface MailAttachmentOpts {
  filename: string;
  content: string | Buffer;
  contentType?: string;
  /** Content-ID встроенной картинки: тело ссылается на неё как cid:… */
  cid?: string;
}

/** Параметры одной отправки письма. */
export interface MailSendOpts {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: readonly MailAttachmentOpts[];
  /** Альтернативная часть письма (для text/calendar METHOD:REQUEST —
   *  почтовые клиенты показывают приглашение с кнопками «Принять/Отклонить»). */
  icalEvent?: { method: string; content: string };
  /** Message-ID письма, на которое отвечаем: по нему почтовик собеседника
   *  складывает ответ в ту же переписку. */
  inReplyTo?: string;
  /** Цепочка Message-ID переписки (заголовок References). */
  references?: readonly string[];
  /** Адрес для уведомления о прочтении (Disposition-Notification-To). */
  readReceiptTo?: string;
  /** Письмо отправил автомат (автоответ): чужие автоответчики на него не отвечают. */
  autoSubmitted?: boolean;
  /**
   * Message-ID письма. Задаём сами, когда то же письмо ещё и кладём в
   * «Отправленные» сервера: у отправленного и у копии он должен совпасть,
   * иначе приём «Отправленных» принял бы копию за другое письмо (#60721).
   */
  messageId?: string;
}

/** Контракт провайдера почты: одна операция — отправить письмо, вернуть messageId. */
export interface MailProvider {
  send(opts: MailSendOpts): Promise<{ messageId: string }>;
}

/**
 * Транспорт «по умолчанию», когда у человека не настроен свой ящик отправки.
 * Выбирается в момент вызова (а не на старте процесса), чтобы env можно было
 * менять в тестах.
 *
 * Было (аудит почты 16.10.2026): без SMTP_HOST возвращался офлайн-мок, и на
 * боевом (SMTP_HOST там не задан) письмо без ящика молча «уходило» в никуда,
 * а в интерфейсе стояло «Отправлено».
 * Стало: мок — только при NODE_ENV=test; в остальных случаях null, и
 * вызывающий говорит человеку «Настройте ящик отправки».
 */
export function getMailProvider(): MailProvider | null {
  const host = process.env.SMTP_HOST;
  if (host && host.length > 0) return new SmtpMailProvider();
  if (process.env.NODE_ENV === 'test') return new MockMailProvider();
  return null;
}

/** Текст ошибки, когда отправить письмо не через что. */
export const NO_SENDER_MESSAGE = 'Настройте ящик отправки: Почта → Настройки → Ящики. Без него письмо уйти не может.';

/**
 * Письмо в форме nodemailer — одна для обоих SMTP-провайдеров. Раньше провайдер
 * по env терял вложения: каждый собирал письмо по-своему.
 */
export function toNodemailerMessage(opts: MailSendOpts): SendMailOptions {
  const references = (opts.references ?? []).filter(Boolean);
  return {
    from: opts.from, to: opts.to, cc: opts.cc, bcc: opts.bcc,
    subject: opts.subject, text: opts.text, html: opts.html,
    ...(opts.attachments?.length
      ? { attachments: opts.attachments.map((a) => ({
          filename: a.filename, content: a.content,
          ...(a.contentType ? { contentType: a.contentType } : {}),
          ...(a.cid ? { cid: a.cid } : {}),
        })) }
      : {}),
    ...(opts.icalEvent ? { icalEvent: { method: opts.icalEvent.method, content: opts.icalEvent.content } } : {}),
    ...(opts.messageId ? { messageId: opts.messageId } : {}),
    ...(opts.inReplyTo ? { inReplyTo: opts.inReplyTo } : {}),
    ...(references.length ? { references } : {}),
    ...(opts.readReceiptTo || opts.autoSubmitted ? { headers: {
      ...(opts.readReceiptTo ? { 'Disposition-Notification-To': opts.readReceiptTo } : {}),
      // RFC 3834 и заголовок Exchange: автоответ на автоответ не отвечают.
      ...(opts.autoSubmitted ? { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' } : {}),
    } } : {}),
  };
}

/** Явный SMTP-конфиг внешнего ящика сотрудника (из email_external_accounts). */
export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;      // SSL (имплицитный TLS, обычно 465)
  requireTls?: boolean; // STARTTLS (обычно 587)
  user: string;
  pass: string;
  accessToken?: string; // XOAUTH2 (OAuth-ящик Google/Microsoft/Яндекс) — вместо pass
  insecure?: boolean;   // не проверять сертификат (self-signed)
}

// Таймауты: без них nodemailer ждёт неопределённо долго, если исходящий порт
// закрыт (частая ситуация — хостинги блокируют SMTP от спама). Лучше быстрая
// понятная ошибка, чем зависший запрос.
const CONNECTION_TIMEOUT_MS = 12_000;
const GREETING_TIMEOUT_MS = 12_000;
const SOCKET_TIMEOUT_MS = 25_000;

function buildTransport(cfg: SmtpConfig): Transporter {
  const auth = cfg.accessToken
    ? { type: 'OAuth2' as const, user: cfg.user, accessToken: cfg.accessToken }
    : cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined;
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    ...(cfg.requireTls ? { requireTLS: true } : {}),
    ...(auth ? { auth } : {}),
    ...(cfg.insecure ? { tls: { rejectUnauthorized: false } } : {}),
  });
}

/** Провайдер на конкретном SMTP-конфиге (внешний ящик сотрудника). */
class ConfiguredSmtpProvider implements MailProvider {
  constructor(private readonly cfg: SmtpConfig) {}
  async send(opts: MailSendOpts): Promise<{ messageId: string }> {
    await assertPublicHost(this.cfg.host, { allowTestLoopback: true });
    const info = await buildTransport(this.cfg).sendMail(toNodemailerMessage(opts));
    return { messageId: info.messageId };
  }
}

/** Создать провайдер по явному SMTP-конфигу. */
export function smtpProviderFromConfig(cfg: SmtpConfig): MailProvider {
  return new ConfiguredSmtpProvider(cfg);
}

/** Проверить SMTP-соединение/аутентификацию (для кнопки «протестировать»). */
export async function verifySmtp(cfg: SmtpConfig): Promise<void> {
  await assertPublicHost(cfg.host);
  await buildTransport(cfg).verify();
}

/** Новый Message-ID в домене адреса отправителя: <время.случайное@домен>. */
export function newMessageId(fromEmail: string): string {
  const domain = /@([a-z0-9.-]+)$/i.exec(fromEmail.trim())?.[1] ?? 'avateam.local';
  return generateMessageId(domain.toLowerCase());
}

/** Генерирует уникальный message-id в формате <...@домен>. */
function generateMessageId(domain: string): string {
  const rand = randomBytes(12).toString('hex');
  return `<${Date.now()}.${rand}@${domain}>`;
}

/**
 * Реальный SMTP-провайдер на nodemailer. Конфиг из env:
 *   SMTP_HOST (обяз.), SMTP_PORT (587), SMTP_SECURE ('true' → TLS, иначе STARTTLS/plain),
 *   SMTP_USER/SMTP_PASS (auth, опц.), SMTP_INSECURE ('true' → не проверять сертификат,
 *   для локальных/self-signed). Транспорт создаётся в момент отправки (env гибок в тестах).
 */
class SmtpMailProvider implements MailProvider {
  async send(opts: MailSendOpts): Promise<{ messageId: string }> {
    const host = process.env.SMTP_HOST ?? '';
    const port = Number(process.env.SMTP_PORT || 587);
    const secure = process.env.SMTP_SECURE === 'true' || port === 465;
    const user = (process.env.SMTP_USER ?? '').trim();
    const pass = process.env.SMTP_PASS ?? '';
    const transport = nodemailer.createTransport({
      host,
      port,
      secure,
      // Те же пределы, что у ящиков сотрудников: по умолчанию nodemailer ждёт
      // сокет до 10 минут — столько же живёт отметка отправки (send_claimed_at),
      // и зависшее письмо успело бы уйти второй раз.
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      greetingTimeout: GREETING_TIMEOUT_MS,
      socketTimeout: SOCKET_TIMEOUT_MS,
      ...(user ? { auth: { user, pass } } : {}),
      ...(process.env.SMTP_INSECURE === 'true' ? { tls: { rejectUnauthorized: false } } : {}),
    });
    const info = await transport.sendMail(toNodemailerMessage(opts));
    return { messageId: info.messageId };
  }
}

/**
 * Мок-провайдер для тестов: работает офлайн и детерминированно по форме, без
 * сетевых вызовов. Генерит messageId вида <mock-...@avateam.local>. Вне тестов
 * не выдаётся (см. getMailProvider).
 */
class MockMailProvider implements MailProvider {
  async send(opts: MailSendOpts): Promise<{ messageId: string }> {
    if (opts.messageId) return { messageId: opts.messageId };
    return { messageId: generateMessageId('mock.avateam.local').replace('<', '<mock-') };
  }
}
