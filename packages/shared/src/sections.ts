// Разделы интерфейса и то, какими маршрутами API они питаются.
//
// Ограничение по разделам — это НАСТОЯЩЕЕ ограничение доступа, а не пункт меню:
// закрытый раздел отдаёт 403 на своих маршрутах, а не просто прячется в шапке.
// Иначе администратор считал бы, что закрыл сотруднику почту, а тот открывал бы
// её прямым запросом. Поэтому каталог живёт здесь: одни и те же ключи читают и
// сервер (гейт по маршруту), и интерфейс (меню и экран настроек пользователя).
//
// Типы объектов («Задача», «Сделка») в этот список НЕ входят: их видимость
// задаётся правами по типу объекта (object_permissions, can(...,'view')) —
// отдельным механизмом, который уже действует. Две ручки для одного и того же
// расходились бы, и было бы непонятно, какая главнее.

import { getLocale, type Locale } from './i18n/core.js';
import { SYSTEM_SECTIONS, localizeSystemName } from './i18n/metamodel.js';

/** Раздел интерфейса. */
export interface SectionDef {
  key: string;
  label: string;
  /**
   * Префиксы путей API, которые обслуживают раздел (после /api).
   * Пустой список — раздел закрывается только в меню: за ним нет собственных
   * маршрутов, доступ к ним и без того ограничен ролью.
   */
  prefixes: readonly string[];
}

/** Каталог разделов. Порядок = порядок в настройках пользователя. */
export const SECTIONS: readonly SectionDef[] = [
  { key: 'documents', label: 'Документооборот', prefixes: ['/document-workflows', '/contracts', '/document-templates'] },
  { key: 'overview', label: 'Обзор', prefixes: ['/overview'] },
  // /channel-bots — боты обращений: закрытый раздел не управляется и прямыми запросами.
  { key: 'channels', label: 'Каналы', prefixes: ['/channels', '/inbound', '/channel-bots', '/helpdesk'] },
  { key: 'dev', label: 'Разработка', prefixes: ['/boards', '/dev', '/wiki', '/wiki-files', '/projects/analytics'] },
  { key: 'mail', label: 'Почта', prefixes: ['/mail', '/email-bindings'] },
  { key: 'calendar', label: 'Календарь', prefixes: ['/calendar'] },
  { key: 'chronicle', label: 'Хроника', prefixes: ['/chronicle'] },
  // Ассистент отвечает под правами спрашивающего, но сам разговор — это ещё и
  // доступ к поиску по всей системе и к действиям над записями. Раздел закрывает
  // и то, и другое: и экран, и маршруты /api/ai (чат, разговоры, действия,
  // настройка ИИ-агентов).
  { key: 'assistant', label: 'Ассистент', prefixes: ['/ai'] },
  {
    key: 'reports',
    label: 'Отчёты',
    prefixes: ['/reports', '/report-metrics', '/report-subscriptions', '/dashboards', '/dashboard-items'],
  },
  // Ключ нужен для проверки маршрутов. Доступ даёт только персональная
  // проверка в financeRouter, назначить его через список разделов нельзя.
  { key: 'finance', label: 'Финансы', prefixes: ['/finance'] },
  // Настройка и администрирование уже закрыты ролью (requireRole owner/admin) —
  // здесь они только для того, чтобы можно было убрать их из меню у admin'а,
  // которому они не нужны. Роль остаётся главной границей.
  { key: 'settings', label: 'Настройка', prefixes: [] },
  { key: 'admin', label: 'Администрирование', prefixes: [] },
] as const;

const KEYS: ReadonlySet<string> = new Set(SECTIONS.map((s) => s.key));

/** Известен ли ключ раздела (чужие ключи в наборе — мусор, а не «всё разрешено»). */
export function isSectionKey(key: string): boolean {
  return KEYS.has(key);
}

/** Отфильтровать набор до известных ключей, сохранив порядок каталога. */
export function normalizeSections(keys: readonly string[]): string[] {
  const wanted = new Set(keys);
  return SECTIONS.filter((s) => wanted.has(s.key)).map((s) => s.key);
}

/**
 * Какому разделу принадлежит путь API (после /api). null — путь общий
 * (записи, справочники, поиск, уведомления) и разделами не ограничивается.
 *
 * Сопоставление по префиксу с проверкой границы: «/mail» закрывает «/mail/…»,
 * но не «/mailboxes».
 */
export function sectionLabel(key: string, locale: Locale = getLocale()): string {
  const def = SECTIONS.find((s) => s.key === key);
  const fallback = def?.label ?? key;
  return localizeSystemName(SYSTEM_SECTIONS[key], fallback, locale);
}

export function getLocalizedSections(locale: Locale = getLocale()): SectionDef[] {
  return SECTIONS.map((s) => ({
    ...s,
    label: localizeSystemName(SYSTEM_SECTIONS[s.key], s.label, locale),
  }));
}

export function sectionOfApiPath(path: string): string | null {
  const clean = (path.split('?')[0] ?? '').toLowerCase();
  for (const section of SECTIONS) {
    for (const prefix of section.prefixes) {
      const lowerPrefix = prefix.toLowerCase();
      if (clean === lowerPrefix || clean.startsWith(`${lowerPrefix}/`)) return section.key;
    }
  }
  return null;
}
