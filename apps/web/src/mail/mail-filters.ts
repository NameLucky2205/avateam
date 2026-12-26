// Условия почтового фильтра: значения по умолчанию, период, описание и
// параметры запроса.
//
// Здесь только чистые функции — состояние живёт в сторе, хранение на сервере.
// Отбор выполняется СЕРВЕРОМ: список отдаёт последние 100 переписок, и фильтр
// «от Иванова за прошлый год» в браузере искал бы совпадения лишь внутри этой
// сотни, ничего не сказав пользователю.

import type { MailAccountScope, MailFolderKey, MailFilterConditions } from '../api';
import type { MailFilters } from './mail-sort';
import { i18n, t } from '@/i18n';

export type MailPeriod = MailFilterConditions['period'];

/** Полки писем: по ним раскладывается входящая почта. */
export const CATEGORY_LABELS: ReadonlyArray<{ value: NonNullable<MailFilterConditions['category']>; label: string }> = [
  { value: 'personal', label: i18n('Переписка') },
  { value: 'social', label: i18n('Соцсети') },
  { value: 'newsletter', label: i18n('Рассылки') },
  { value: 'service', label: i18n('Уведомления') },
];

/** Встроенные полки: «Клиенты» вычисляется по справочнику и не является целью правила. */
export type MailShelf = NonNullable<MailFilterConditions['category']> | 'clients';
export const SHELF_LABELS: ReadonlyArray<{ value: MailShelf; label: string }> = [
  { value: 'clients', label: i18n('Клиенты') },
  ...CATEGORY_LABELS,
];

export const PERIOD_LABELS: ReadonlyArray<{ value: MailPeriod; label: string }> = [
  { value: 'any', label: i18n('за всё время') },
  { value: 'today', label: i18n('сегодня') },
  { value: 'week', label: i18n('за неделю') },
  { value: 'month', label: i18n('за месяц') },
  { value: 'year', label: i18n('за год') },
  { value: 'range', label: i18n('свой период') },
];

/** Пустые условия: ничего не отобрано, папка — «Входящие». */
export function emptyConditions(): MailFilterConditions {
  return {
    folder: 'inbox',
    account: null,
    labelName: null,
    category: null,
    from: '',
    subject: '',
    query: '',
    unreadOnly: false,
    withAttachments: false,
    starredOnly: false,
    period: 'any',
    dateFrom: null,
    dateTo: null,
  };
}

function isoDay(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysBack(now: Date, days: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - days);
  return isoDay(d);
}

/**
 * Превратить период в границы дат (местный календарь человека): «сегодня»
 * означает его сегодня, а не сегодня по Гринвичу.
 *
 * Свой период с перепутанными краями (с 31-го по 1-е) молча не разворачиваем —
 * такой отбор вернёт пусто, и это честнее, чем показать не тот промежуток.
 */
export function resolvePeriod(
  c: Readonly<MailFilterConditions>, now: Date,
): { dateFrom: string | null; dateTo: string | null } {
  switch (c.period) {
    case 'today': return { dateFrom: isoDay(now), dateTo: isoDay(now) };
    case 'week': return { dateFrom: daysBack(now, 6), dateTo: isoDay(now) };
    case 'month': return { dateFrom: daysBack(now, 29), dateTo: isoDay(now) };
    case 'year': return { dateFrom: daysBack(now, 364), dateTo: isoDay(now) };
    case 'range': return { dateFrom: c.dateFrom, dateTo: c.dateTo };
    case 'any':
    default: return { dateFrom: null, dateTo: null };
  }
}

/** Начало местных суток указанной даты как абсолютный момент. */
function startOfLocalDay(day: string, shiftDays = 0): string | null {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d + shiftDays, 0, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

/**
 * Границы периода АБСОЛЮТНЫМИ моментами. Сервер хранит время писем с зоной, и
 * сравнение с полуночью по Гринвичу теряло бы письма первых часов суток: письмо,
 * пришедшее в Москве в 01:20, по Гринвичу относится ещё ко вчера.
 *
 * Верхняя граница — начало СЛЕДУЮЩИХ суток (сервер сравнивает строго меньше),
 * поэтому последний день периода входит целиком.
 */
export function periodBounds(
  c: Readonly<MailFilterConditions>, now: Date,
): { after: string | null; before: string | null } {
  const { dateFrom, dateTo } = resolvePeriod(c, now);
  return {
    after: dateFrom ? startOfLocalDay(dateFrom) : null,
    before: dateTo ? startOfLocalDay(dateTo, 1) : null,
  };
}

/** Условия, которые сервер применяет к списку писем (папка и ящик идут отдельно). */
export function conditionsToParams(
  c: Readonly<MailFilterConditions>, labelId: number | null, now: Date,
): Record<string, string> {
  const params: Record<string, string> = {};
  const { after, before } = periodBounds(c, now);

  if (c.from) params.from = c.from;
  if (c.subject) params.subject = c.subject;
  if (after) params.after = after;
  if (before) params.before = before;
  if (c.category) params.category = c.category;
  if (c.unreadOnly) params.unread = '1';
  if (c.withAttachments) params.attachments = '1';
  if (c.starredOnly) params.starred = '1';
  if (labelId != null) params.label = String(labelId);

  return params;
}

/**
 * Быстрые фильтры-чипы и выбранная метка → параметры запроса.
 *
 * Имена совпадают с conditionsToParams: сервер разбирает и то и другое одним
 * parseMailFilter. Отбор обязан быть серверным по той же причине, что и у
 * сохранённых фильтров: список отдаёт последние 100 переписок, поэтому
 * «Непрочитанные» в браузере искали бы их только внутри этой сотни — папка с
 * непрочитанными за её пределами показывала бы пустоту при живом счётчике.
 */
export function quickFilterParams(
  f: Readonly<MailFilters>, activeLabel: number | null,
): Record<string, string> {
  const params: Record<string, string> = {};
  if (f.unreadOnly) params.unread = '1';
  if (f.realOnly) params.real = '1';
  if (f.withAttachments) params.attachments = '1';
  if (f.starredOnly) params.starred = '1';
  if (activeLabel != null) params.label = String(activeLabel);
  return params;
}

/** Сколько условий отбора задано (для цифры рядом с фильтром). Папка не в счёт. */
export function countConditions(c: Readonly<MailFilterConditions>): number {
  let n = 0;
  if (c.account !== null) n += 1;
  if (c.labelName) n += 1;
  if (c.category) n += 1;
  if (c.from) n += 1;
  if (c.subject) n += 1;
  if (c.query) n += 1;
  if (c.unreadOnly) n += 1;
  if (c.withAttachments) n += 1;
  if (c.starredOnly) n += 1;
  if (c.period !== 'any') n += 1;
  return n;
}

/** Понятное описание условий — чтобы по фильтру было видно, что он отбирает. */
export function describeConditions(
  c: Readonly<MailFilterConditions>,
  folderLabel: (k: MailFolderKey) => string,
  accountLabel: (a: MailAccountScope) => string,
): string {
  const parts: string[] = [folderLabel(c.folder)];

  if (c.account !== null) parts.push(accountLabel(c.account));
  if (c.from) parts.push(t('от «{v0}»', { v0: c.from }));
  if (c.subject) parts.push(t('тема «{v0}»', { v0: c.subject }));
  if (c.query) parts.push(t('слово «{v0}»', { v0: c.query }));
  if (c.labelName) parts.push(t('метка «{v0}»', { v0: c.labelName }));
  if (c.unreadOnly) parts.push(t('непрочитанные'));
  if (c.withAttachments) parts.push(t('со вложением'));
  if (c.starredOnly) parts.push(t('избранные'));

  if (c.period === 'range') {
    // Незаполненный край — это «без ограничения», а не ошибка.
    if (c.dateFrom && c.dateTo) parts.push(t('с {v0} по {v1}', { v0: c.dateFrom, v1: c.dateTo }));
    else if (c.dateFrom) parts.push(t('с {v0}', { v0: c.dateFrom }));
    else if (c.dateTo) parts.push(t('по {v0}', { v0: c.dateTo }));
  } else if (c.period !== 'any') {
    const rawPeriod = PERIOD_LABELS.find((p) => p.value === c.period)?.label;
    parts.push(rawPeriod ? t(rawPeriod) : '');
  }

  return parts.filter(Boolean).join(' · ');
}
