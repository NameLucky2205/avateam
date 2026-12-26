/**
 * Страницы списка почты: «Показать ещё».
 *
 * Было (аудит почты 16.10.2026, M11): сервер отдавал 100 последних веток, и
 * всё, что старше, было недостижимо ничем, кроме поиска. Стало: курсор по
 * последней строке страницы (закреплена ли ветка, дата, ключ) — сервер
 * продолжает с неё. Чистые функции: проверяются тестами без окружения.
 */
import type { MailThread } from '../api';
import { flatThreadMessageId } from './mail-types';

/** Строк в странице — столько отдаёт сервер за раз. */
export const MAIL_PAGE_SIZE = 100;

/** Полная страница — значит, за ней, скорее всего, есть ещё. */
export function pageMayContinue(pageLength: number): boolean {
  return pageLength >= MAIL_PAGE_SIZE;
}

/**
 * Параметры следующей страницы по последней строке текущей (в порядке
 * сервера, а не после сортировки на клиенте). Плоский список — ключ id письма.
 */
export function nextPageParams(last: MailThread | undefined): Record<string, string> | null {
  if (!last) return null;
  const messageId = flatThreadMessageId(last.threadId);
  return {
    cursorPinned: last.starred ? '1' : '0',
    cursorAt: new Date(last.date).toISOString(),
    cursorKey: messageId != null ? String(messageId) : last.threadId,
  };
}

/** Дописать страницу к списку без повторов (ветка могла сдвинуться между запросами). */
export function appendPage(current: readonly MailThread[], page: readonly MailThread[]): MailThread[] {
  const seen = new Set(current.map((t) => t.threadId));
  return [...current, ...page.filter((t) => !seen.has(t.threadId))];
}
