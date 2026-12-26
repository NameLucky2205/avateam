// Чистые утилиты для конвертации письма в сделку/договор.
// Без сайд-эффектов и без any в публичных сигнатурах — держим вне .vue-компонента
// ради высокой когезии и удобства тестирования.

/** Публичные почтовые домены — для них юрлицо из домена не выводим. */
const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com', 'mail.ru', 'yandex.ru', 'ya.ru', 'outlook.com', 'hotmail.com',
  'yahoo.com', 'icloud.com', 'bk.ru', 'list.ru', 'inbox.ru', 'rambler.ru',
]);

// Простая, но практичная проверка email (валидация на границе формы).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Проверяет, что строка похожа на корректный email-адрес. */
export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

/** Делает первую букву заглавной (для названия юрлица из домена). */
function capitalize(value: string): string {
  if (!value) return '';
  const first = value[0] ?? '';
  return first.toUpperCase() + value.slice(1);
}

/**
 * Предполагаемое название юрлица из домена email.
 * Для публичных доменов (gmail, mail.ru, …) — пустая строка (юрлицо не выводим).
 * Иначе — часть домена до первой точки с заглавной буквы (acme.com → «Acme»).
 */
export function companyFromEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at < 0) return '';
  const domain = trimmed.slice(at + 1);
  if (!domain || PUBLIC_EMAIL_DOMAINS.has(domain)) return '';
  const label = domain.split('.')[0] ?? '';
  return capitalize(label);
}

/** Адрес из письма (как в MailAddress). */
interface Address {
  name: string | null;
  email: string;
}

/** С кем переписка — кого предлагать контактом и юрлицом. */
export interface ConvertCounterpart {
  name: string;
  email: string;
  /** Юрлицо по домену; пусто — домен публичный или свой. */
  company: string;
}

function domainOf(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 0 ? '' : email.slice(at + 1).trim().toLowerCase();
}

/**
 * С кем переписка: у входящего письма — отправитель, у исходящего — первый
 * адресат из «Кому», затем из копии. Свои адреса и домены своей компании
 * контактом и юрлицом не становятся; публичные домены (gmail.com, mail.ru)
 * своими не считаются, даже если на них заведён собственный ящик.
 *
 * Было (жучок №197): форма всегда брала отправителя — в своём исходящем
 * письме контактом предлагался сам сотрудник, а юрлицом — его же компания
 * по домену.
 */
export function counterpartOf(
  message: { direction: 'in' | 'out'; from: Address; to: readonly Address[]; cc?: readonly Address[] },
  own: readonly string[],
): ConvertCounterpart | null {
  const ownEmails = new Set(own.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const ownDomains = new Set(
    [...ownEmails].map(domainOf).filter((d) => d && !PUBLIC_EMAIL_DOMAINS.has(d)),
  );
  const isOwn = (email: string): boolean => {
    const e = email.trim().toLowerCase();
    return ownEmails.has(e) || ownDomains.has(domainOf(e));
  };
  const candidates = message.direction === 'out'
    ? [...message.to, ...(message.cc ?? [])]
    : [message.from];
  const party = candidates.find((a) => isValidEmail(a.email) && !isOwn(a.email));
  if (!party) return null;
  const email = party.email.trim();
  return { name: party.name?.trim() ?? '', email, company: companyFromEmail(email) };
}
