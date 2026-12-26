// Виртуальный почтовый адрес записи.
//
// Домен приходит с сервера (/api/auth/me → inboxDomain): в коде он раньше был
// прибит как inbox.avateam.app, и карточка предлагала копировать адрес, на
// который почта не доходит. Домен не настроен — адреса нет, и блок не
// показывается вовсе.
import { currentUser } from '../auth';

/** Домен виртуальных адресов записей или null, если приём на записи не настроен. */
export function inboxDomain(): string | null {
  return currentUser.value?.inboxDomain ?? null;
}

/**
 * Виртуальный почтовый адрес записи: `${typeKey}-${id}@${домен}`.
 * null — домен не настроен, показывать нечего.
 */
export function recordInboxAddress(typeKey: string, id: number): string | null {
  const domain = inboxDomain();
  return domain ? `${typeKey}-${id}@${domain}` : null;
}
