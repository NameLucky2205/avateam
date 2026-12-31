// Lazy-loaded localization helper for the F1 Help Center and its interactive demos.
// Reads active locale reactively via @avateam/shared's getLocale() so Vue templates
// and computed properties update immediately when the user switches RU <-> EN.

import { getLocale, interpolate, t, type Locale, type TranslationParams } from '@avateam/shared';

export const HELP_EN_STRINGS: Readonly<Record<string, string>> = {
  // HelpArticleBody
  'Текущий раздел': 'Current section',
  'Недавние обновления раздела «{section}»': 'Recent updates in "{section}"',
  'Все версии': 'All versions',
  'Новое': 'New',
  'Исправлено': 'Fixed',
  'Связанные темы': 'Related topics',
  'Не нашли ответ?': "Didn't find what you need?",
  'База знаний компании': 'Company Knowledge Base',
  'Спросить ИИ': 'Ask AI',
  'Сообщить о проблеме': 'Report a Bug',

  // HelpDrawer
  'По разделу': 'This section',
  'Все темы': 'All topics',
  'Клавиши': 'Shortcuts',
  'Контекстная справка Team ERP по текущему разделу':
    'Context-sensitive AVATEAM help for the current section',
  'Справка Team ERP': 'AVATEAM Help',
  'Открыть Справочный центр во весь экран': 'Open full-screen Help Center',
  'На весь экран': 'Full screen',
  'Закрыть справку': 'Close help',
  'Закрыть (Esc)': 'Close (Esc)',
  'Поиск по справке (почта, SLA, 1С, клавиши…)': 'Search help (mail, SLA, 1C, shortcuts…)',
  'Поиск по справке': 'Search help',
  'Очистить поиск': 'Clear search',
  'Режим справки': 'Help view',
  'К текущему разделу': 'Back to current section',
  'Найдено статей:': 'Articles found:',
  'По запросу «{query}» ничего не найдено. Попробуйте другое слово или откройте список всех тем.':
    'No articles matched "{query}". Try another keyword or browse all topics.',
  'Показать все темы': 'Show all topics',
  'Раздел: {heading}': 'Section: {heading}',
  'Здесь': 'Here',

  // HelpCenterView
  'Справочный центр Team ERP': 'AVATEAM Help Center',
  'Инструкции по всем разделам, горячие клавиши и обновления':
    'Guides for every section, keyboard shortcuts, and recent updates',
  'Открыть раздел': 'Open section',
  'Что нового / Версии': "What's New / Releases",
  'Навигация по справке': 'Help navigation',
  'Разделы справки': 'Help topics',
  'Поиск по справке…': 'Search help…',
  'Поиск по Справочному центру': 'Search Help Center',
  'Найдено: {count}': 'Found: {count}',
  'Ничего не найдено': 'No results found',
  'Быстрый вызов откуда угодно': 'Quick shortcut anywhere',
  'Статья справки': 'Help article',
  'Оглавление статьи': 'Article table of contents',
  'На этой странице': 'On this page',

  // HelpDemoShell
  'Интерактивный пример: {title}': 'Interactive example: {title}',
  'Интерактивный пример': 'Interactive example',
  'Сбросить': 'Reset',
  'Что происходит в Team ERP': 'What happens in AVATEAM',
  'Событий: {count}': 'Events: {count}',
};

/**
 * Translate a Help Center UI string reactively using @avateam/shared's getLocale().
 */
export function ht(
  source: string,
  params?: TranslationParams,
  localeOverride?: Locale,
): string {
  const locale = localeOverride ?? getLocale();
  if (locale === 'ru') return interpolate(source, params);
  const local = Object.prototype.hasOwnProperty.call(HELP_EN_STRINGS, source)
    ? HELP_EN_STRINGS[source]
    : undefined;
  if (local !== undefined) return interpolate(local, params);
  return t(source, params, locale);
}

/**
 * Pick a localized Russian or English value reactively for interactive playground state.
 */
export function bi<T>(ru: T, en: T, localeOverride?: Locale): T {
  return (localeOverride ?? getLocale()) === 'en' ? en : ru;
}
