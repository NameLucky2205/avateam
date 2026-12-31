/**
 * Быстрый ответ внизу переписки (GitLab #178): поле как в мессенджере. Адресаты,
 * тема и письмо, на которое отвечаем, берутся из ветки — у клиента ответ встаёт
 * в ту же цепочку. Здесь логика без сети и без DOM.
 */
import type { MailAddress, MailMessageDetail, MailSendInput } from '../api';
import { prefixedSubject, quoteBody } from './mail-types';
import { t as tr } from '@/i18n';

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lower = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();

/** На какое письмо отвечаем: последнее входящее, иначе последнее в ветке. */
export function quickReplyBase<T extends { direction: 'in' | 'out' }>(messages: readonly T[]): T | null {
  return [...messages].reverse().find((m) => m.direction === 'in') ?? messages[messages.length - 1] ?? null;
}

/** Кому уйдёт ответ: отправителю входящего; у своего письма — тем же адресатам. */
export function quickReplyRecipients(
  base: Pick<MailMessageDetail, 'direction' | 'from' | 'to'> & { mailboxEmail?: string | null },
  own: readonly string[],
): MailAddress[] {
  const mine = new Set([...own, base.mailboxEmail ?? ''].map(lower).filter(Boolean));
  const fromKey = lower(base.from.email);
  const fromIsMe = base.direction === 'out' || mine.has(fromKey);
  const list = fromIsMe ? base.to : [base.from];
  const seen = new Set<string>(mine);
  if (fromIsMe && fromKey) seen.add(fromKey);
  return list.filter((a) => {
    const key = lower(a.email);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Текст поля → HTML письма: абзацы по пустой строке, переносы сохраняются. */
export function textToHtml(text: string): string {
  return text.replace(/\r\n/g, '\n').trim().split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
}

export interface QuickReplyContext {
  /** Свои адреса: себе ответ не шлём. */
  own: readonly string[];
  /** Подключённые ящики: отвечаем с того, куда пришло письмо. */
  accounts: ReadonlyArray<{ id: number; email: string }>;
  /** Готовый HTML подписи (уже очищенный) или пусто. */
  signatureHtml: string;
}

/** Почему ответ нельзя отправить; null — можно. */
export function quickReplyError(text: string, base: Pick<MailMessageDetail, 'direction' | 'from' | 'to'> | null, own: readonly string[]): string | null {
  if (!base) return tr('Отвечать не на что');
  if (!text.trim()) return tr('Напишите ответ');
  if (!quickReplyRecipients(base, own).length) return tr('В переписке нет внешнего адресата — откройте полный ответ');
  return null;
}

/** Письмо-ответ: тема и цепочка из ветки, ниже текста — подпись и цитата исходного. */
export function quickReplyBody(base: MailMessageDetail, text: string, ctx: QuickReplyContext): MailSendInput {
  const quote = quoteBody(base.bodyText);
  const who = base.from.name || base.from.email;
  const quoteHtml = quote ? `<p><br></p><blockquote>${escapeHtml(tr('{v0} писал(а):', { v0: who }))}<br>${escapeHtml(base.bodyText).replace(/\r?\n/g, '<br>')}</blockquote>` : '';
  const account = ctx.accounts.find((a) => lower(a.email) === lower(base.mailboxEmail));
  return {
    to: quickReplyRecipients(base, ctx.own).map((a) => a.email).join(', '),
    subject: prefixedSubject('Re', base.subject),
    text: [text.trim(), quote ? tr('{v0} писал(а):\n{v1}', { v0: who, v1: quote }) : ''].filter(Boolean).join('\n\n'),
    html: `${textToHtml(text)}${ctx.signatureHtml ? `<p><br></p>${ctx.signatureHtml}` : ''}${quoteHtml}`,
    inReplyTo: base.id,
    accountId: account?.id ?? null,
  };
}

export interface QuickTemplate { id: number; name: string; body: string }

/**
 * Шаблоны по «/»: поле начинается с косой черты — показываем шаблоны, чьё
 * название содержит набранное после неё. Иначе подсказки нет.
 */
export function matchTemplates(text: string, templates: readonly QuickTemplate[]): QuickTemplate[] | null {
  if (!text.startsWith('/') || text.includes('\n')) return null;
  const query = text.slice(1).trim().toLowerCase();
  return templates.filter((t) => t.name.toLowerCase().includes(query)).slice(0, 8);
}
