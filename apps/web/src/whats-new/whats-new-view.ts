// Как разложить записи «Что нового» в окне: по разделам, внутри — новое, потом исправленное.

import type { WhatsNewEntry, WhatsNewRelease } from '../api';
import { pluralRu } from '../lib/format';

/** Порядок разделов — как на сервере (apps/api/src/changelog/entries.ts, CHANGE_SECTIONS). */
export const SECTION_ORDER: readonly string[] = [
  'Почта', 'Задачи и проекты', 'Обращения', 'Звонки', 'Сделки и клиенты', 'Договоры и документы',
  'Финансы', 'Календарь', 'Отчёты', 'Сотрудники и профиль', 'Разработка', 'Ассистент',
  'Настройки и права', 'Общее',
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
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'ru'));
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
  if (added) parts.push(`${added} ${pluralRu(added, 'новинка', 'новинки', 'новинок')}`);
  if (fixed) parts.push(`${fixed} ${pluralRu(fixed, 'исправление', 'исправления', 'исправлений')}`);
  return parts.join(' и ');
}

/** «Вышла версия 0.0.5» или «Обновление версии 0.0.5». */
export function headline(state: { current: WhatsNewRelease | null; newReleases: readonly WhatsNewRelease[] }): string {
  const versions = state.newReleases.map((r) => r.version).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (versions.length === 1) return `Вышла версия ${versions[0]}`;
  if (versions.length > 1) return `Вышли версии ${versions.slice(0, -1).join(', ')} и ${versions[versions.length - 1]}`;
  return state.current ? `Обновление версии ${state.current.version}` : 'Обновление';
}

const DAY = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const FULL_DAY = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

/** «22 ноября». */
export function dayOf(iso: string): string {
  return DAY.format(new Date(iso));
}

/** «22 ноября 2026 г.» — для страницы «О программе», где версии за разные годы. */
export function fullDayOf(iso: string): string {
  return FULL_DAY.format(new Date(iso));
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
