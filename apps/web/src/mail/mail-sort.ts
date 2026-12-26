import { intlLocale } from '@/i18n';
// Чистые функции клиентской сортировки и фильтрации списка переписок (тредов).
// Вынесены из use-mail для высокой когезии и тестируемости (без сайд-эффектов,
// без any). Стор импортирует их и применяет к загруженному списку иммутабельно.
//
// Список теперь — ТРЕДЫ (MailThread): фильтры/сортировка/метка работают по треду.
import type { MailThread } from '../api';

/** Клиентская сортировка списка переписок (по загруженному списку). */
export type MailSortBy = 'date_desc' | 'date_asc' | 'sender' | 'subject' | 'unread_first';

/** Клиентские быстрые фильтры списка (поверх серверного поиска). */
export interface MailFilters {
  unreadOnly: boolean;
  /** Только реальные переписки — без полок рассылок/уведомлений/соцсетей. */
  realOnly: boolean;
  withAttachments: boolean;
  starredOnly: boolean;
}

/** Время последнего письма треда в мс (битые/пустые даты уходят в конец). */
function threadTime(t: MailThread): number {
  const ms = new Date(t.date).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

/** Ключ строки для сортировки по отправителю последнего письма, нижний регистр. */
function senderKey(t: MailThread): string {
  const name = t.last?.name?.trim();
  return (name || t.last?.email || '').toLowerCase();
}

/** Проходит ли тред активные клиентские фильтры и фильтр-метку. */
export function matchesFilters(
  t: MailThread,
  filters: Readonly<MailFilters>,
  activeLabel: number | null,
): boolean {
  if (filters.unreadOnly && t.unread === 0) return false;
  if (filters.withAttachments && !t.hasAttachments) return false;
  if (filters.starredOnly && !t.starred) return false;
  if (activeLabel != null && !t.labelIds.includes(activeLabel)) return false;
  return true;
}

/** Компаратор для выбранной сортировки (стабильность даёт Array.prototype.sort). */
export function compareBySort(a: MailThread, b: MailThread, sortBy: MailSortBy): number {
  // Закреплённое звездой остаётся сверху при любой сортировке — как на сервере.
  // Клиентов вверх больше не поднимаем (01.12.2026): за три месяца их ветки
  // закрыли всю свежую почту; клиенты собраны на полке «Клиенты».
  if (a.starred !== b.starred) return a.starred ? -1 : 1;
  switch (sortBy) {
    case 'date_asc':
      return threadTime(a) - threadTime(b);
    case 'sender':
      return senderKey(a).localeCompare(senderKey(b), intlLocale());
    case 'subject':
      return (a.subject || '').localeCompare(b.subject || '', intlLocale());
    case 'unread_first': {
      // Треды с непрочитанными выше, внутри групп — сначала новые.
      const au = a.unread > 0;
      const bu = b.unread > 0;
      if (au !== bu) return au ? -1 : 1;
      return threadTime(b) - threadTime(a);
    }
    case 'date_desc':
    default:
      return threadTime(b) - threadTime(a);
  }
}

/**
 * Применяет фильтры (вкл. фильтр-метку) и сортировку к списку тредов иммутабельно
 * (копия → filter → sort). Исходный массив не мутируется.
 */
export function applyThreadView(
  threads: readonly MailThread[],
  filters: Readonly<MailFilters>,
  sortBy: MailSortBy,
  activeLabel: number | null,
): MailThread[] {
  return [...threads]
    .filter((t) => matchesFilters(t, filters, activeLabel))
    .sort((a, b) => compareBySort(a, b, sortBy));
}

/** Количество активных клиентских фильтров (для индикатора в тулбаре). */
export function countActiveFilters(filters: Readonly<MailFilters>): number {
  return (
    (filters.unreadOnly ? 1 : 0) +
    (filters.withAttachments ? 1 : 0) +
    (filters.starredOnly ? 1 : 0)
  );
}
