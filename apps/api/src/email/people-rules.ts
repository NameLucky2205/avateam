/**
 * Вид «Люди» в почте (GitLab #176): вся переписка с человеком одной лентой,
 * независимо от темы. Здесь правила без базы: кто собеседник письма, под каким
 * ключом он стоит в списке и какие письма в «Люди» не попадают.
 */
import { isNoReplyAddress, normalizeAddress } from './contact-link.js';

/** Общие адреса: за ними отдел, а не человек — с карточкой контакта их не склеиваем. */
const SHARED_LOCAL = /^(info|office|sales|support|help|helpdesk|contact|contacts|hello|admin|mail|post|zakaz|order|orders|buh|bux|hr|marketing|pr|reception|secretary|priemnaya|sekretar)([.+-]|$)/;
/** Полки, за которыми не человек: рассылки, уведомления сервисов, соцсети. */
const NOT_PEOPLE = new Set(['newsletter', 'service', 'social']);

export function isSharedAddress(raw: string | null | undefined): boolean {
  const local = normalizeAddress(raw).split('@')[0] ?? '';
  return SHARED_LOCAL.test(local);
}

export interface PeopleRow {
  id: number;
  direction: 'in' | 'out';
  fromName: string | null;
  fromEmail: string;
  /** Первый адресат письма — собеседник у исходящего. */
  toName: string | null;
  toEmail: string | null;
  contactId: number | null;
  contactName: string | null;
  category: string | null;
  unread: boolean;
  subject: string;
  preview: string;
  date: string;
}

export interface Person {
  /** contact:<id> — контакт CRM; addr:<email> — адрес без контакта или общий адрес. */
  key: string;
  name: string;
  email: string;
  contactId: number | null;
  lastSubject: string;
  lastPreview: string;
  lastDate: string;
  lastDirection: 'in' | 'out';
  unread: number;
  total: number;
}

/** С кем это письмо: отправитель входящего, первый адресат исходящего. */
export function counterpart(row: Pick<PeopleRow, 'direction' | 'fromName' | 'fromEmail' | 'toName' | 'toEmail'>): { name: string | null; email: string } {
  return row.direction === 'in'
    ? { name: row.fromName, email: normalizeAddress(row.fromEmail) }
    : { name: row.toName, email: normalizeAddress(row.toEmail) };
}

/**
 * Ключ собеседника; null — письмо в «Люди» не попадает (робот, рассылка, нет адреса).
 * Общий адрес стоит отдельной строкой, даже если привязан к контакту: с info@
 * пишут разные люди, и склеивать их с перепиской одного человека нельзя.
 */
export function personKey(row: Pick<PeopleRow, 'direction' | 'fromName' | 'fromEmail' | 'toName' | 'toEmail' | 'contactId' | 'category'>): string | null {
  const { email } = counterpart(row);
  if (!email || isNoReplyAddress(email)) return null;
  if (row.direction === 'in' && NOT_PEOPLE.has(row.category ?? '')) return null;
  if (row.contactId != null && !isSharedAddress(email)) return `contact:${row.contactId}`;
  return `addr:${email}`;
}

/** Разобрать ключ из адреса запроса; мусор — null. */
export function parsePersonKey(key: string): { contactId: number } | { email: string } | null {
  const contact = /^contact:(\d{1,15})$/.exec(key);
  if (contact) return { contactId: Number(contact[1]) };
  const addr = /^addr:(\S{3,320})$/.exec(key);
  return addr && addr[1]!.includes('@') ? { email: normalizeAddress(addr[1]) } : null;
}

/** Строки писем (новые первыми) → собеседники: последнее письмо, непрочитанные, всего. */
export function groupPeople(rows: readonly PeopleRow[]): Person[] {
  const people = new Map<string, Person>();
  for (const row of rows) {
    const key = personKey(row);
    if (key == null) continue;
    const party = counterpart(row);
    const seen = people.get(key);
    if (!seen) {
      people.set(key, {
        key, email: party.email, contactId: key.startsWith('contact:') ? row.contactId : null,
        name: (key.startsWith('contact:') ? row.contactName : null) || party.name || party.email,
        lastSubject: row.subject, lastPreview: row.preview, lastDate: row.date, lastDirection: row.direction,
        unread: row.unread && row.direction === 'in' ? 1 : 0, total: 1,
      });
      continue;
    }
    people.set(key, { ...seen, total: seen.total + 1, unread: seen.unread + (row.unread && row.direction === 'in' ? 1 : 0) });
  }
  return [...people.values()].sort((l, r) => r.lastDate.localeCompare(l.lastDate));
}
