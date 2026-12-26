// Как разложить записи «Что нового» в окне: по разделам, внутри — новое, потом исправленное.

import type { WhatsNewEntry, WhatsNewRelease } from '../api';
import { i18n, intlLocale, t, tp } from '@/i18n';

/** Порядок разделов — как на сервере (apps/api/src/changelog/entries.ts, CHANGE_SECTIONS). */
export const SECTION_ORDER: readonly string[] = [
  i18n('Почта'), i18n('Задачи и проекты'), i18n('Обращения'), i18n('Звонки'), i18n('Сделки и клиенты'), i18n('Договоры и документы'),
  i18n('Финансы'), i18n('Календарь'), i18n('Отчёты'), i18n('Сотрудники и профиль'), i18n('Разработка'), i18n('Ассистент'),
  i18n('Настройки и права'), i18n('Общее'),
];

export interface SectionGroup {
  section: string;
  added: WhatsNewEntry[];
  fixed: WhatsNewEntry[];
}

const rank = (section: string): number => {
  const i = SECTION_ORDER.indexOf(section);
  return i === -1 ? SECTION_ORDER.length : i;
};

/** Разделы в порядке продукта; раздел, которого интерфейс ещё не знает, — в конце, а не пропадает. */
export function groupBySection(entries: readonly WhatsNewEntry[]): SectionGroup[] {
  const sections = [...new Set(entries.map((e) => e.section))]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, intlLocale()));
  return sections.map((section) => ({
    section,
    added: entries.filter((e) => e.section === section && e.kind === 'new'),
    fixed: entries.filter((e) => e.section === section && e.kind === 'fix'),
  }));
}

/** «2 новинки и 1 исправление». */
export function countLine(entries: readonly WhatsNewEntry[]): string {
  const added = entries.filter((e) => e.kind === 'new').length;
  const fixed = entries.length - added;
  const parts: string[] = [];
  if (added) parts.push(`${added} ${tp(added, ['новинка', 'новинки', 'новинок'], ['new feature', 'new features'])}`);
  if (fixed) parts.push(`${fixed} ${tp(fixed, ['исправление', 'исправления', 'исправлений'], ['fix', 'fixes'])}`);
  return parts.join(t(' и '));
}

/** «Вышла версия 0.0.5» или «Обновление версии 0.0.5». */
export function headline(state: { current: WhatsNewRelease | null; newReleases: readonly WhatsNewRelease[] }): string {
  const versions = state.newReleases.map((r) => r.version).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (versions.length === 1) return t('Вышла версия {v0}', { v0: versions[0] });
  if (versions.length > 1) return t('Вышли версии {v0} и {v1}', { v0: versions.slice(0, -1).join(', '), v1: versions[versions.length - 1] });
  return state.current ? t('Обновление версии {v0}', { v0: state.current.version }) : t('Обновление');
}

/** «22 ноября». */
export function dayOf(iso: string): string {
  return new Date(iso).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'long' });
}

/** «22 ноября 2026 г.» — для страницы «О программе», где версии за разные годы. */
export function fullDayOf(iso: string): string {
  return new Date(iso).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'long', year: 'numeric' });
}

export interface PageRelease {
  version: string;
  releasedAt: string;
  entries: WhatsNewEntry[];
  /** Текущая версия — сверху и с пометкой. */
  current: boolean;
}

/**
 * Версии для страницы «О программе»: новые сверху (по номеру, а не по дате —
 * запись о прошлой версии могла лечь позже), только те, о которых есть что
 * сказать.
 */
export function pageReleases(history: {
  current: WhatsNewRelease | null;
  releases: readonly (WhatsNewRelease & { entries: WhatsNewEntry[] })[];
}): PageRelease[] {
  return history.releases
    .filter((r) => r.entries.length > 0)
    .map((r) => ({ ...r, current: r.version === history.current?.version }))
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
}
