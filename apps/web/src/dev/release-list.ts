// Список «Релизы» (GitLab #392): группы, состояние и подпись строки. Чистые правила.
import type { ReleaseForecast, ReleaseListItem } from '../api/dev-product-releases';
import { ddmm, tasksText } from './backlog-rows';
import { compactDayWithYear, localDateInput } from './dev-dates';
import type { DevTone } from './dev-tones';
import { parseLinkId } from './board-start';
import { RELEASE_STATE } from './product-release';
import { t, tp } from '@/i18n';

/** Открытый релиз в адресе — номером его доски: им же живут прежние ссылки на релиз. */
export const RELEASE_KEY = 'release';
/** Вид экрана в адресе; нет ключа — на верхнем уровне версии, внутри проекта список с карточкой. */
export const RELEASES_VIEW_KEY = 'releases';
export type ReleasesView = 'versions' | 'list' | 'timeline' | 'build' | 'version';
export const parseReleasesView = (raw: string | null): ReleasesView | null =>
  (raw === 'versions' || raw === 'list' || raw === 'timeline' || raw === 'build' || raw === 'version' ? raw : null);
export const parseReleaseLink = (raw: string | null): number | null => parseLinkId(raw);

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
export const daysText = (n: number): string => `${n} ${tp(n, ['день', 'дня', 'дней'], ['day', 'days'])}`;
const todayOf = (now: Date): string => localDateInput(now.toISOString());
/** «30.01», а в другом году — «30.01.27». */
export function shortDay(value: string, now: Date): string {
  const day = localDateInput(value);
  return day.slice(0, 4) === String(now.getFullYear()) ? ddmm(day) : compactDayWithYear(day);
}

export interface ReleaseOutlook { label: string; tone: DevTone }
/** Успеваем ли: слова и пороги те же, что на экране «Проекты». */
export function releaseOutlook(r: Pick<ReleaseListItem, 'state' | 'total' | 'closed' | 'endsOn' | 'forecast'>, now: Date): ReleaseOutlook {
  // Цвет в списке — только у идущих: у них решают, успевают ли.
  if (r.state !== 'active') return { label: t(RELEASE_STATE[r.state].text), tone: 'neutral' };
  if (r.total > 0 && r.closed >= r.total) return { label: t('готов к выпуску'), tone: 'success' };
  if (!r.endsOn) return { label: t('срок не задан'), tone: 'neutral' };
  if (r.endsOn < todayOf(now)) return { label: t('срок прошёл'), tone: 'danger' };
  const { p50 = null, p85 = null } = r.forecast ?? {};
  if (!p50) return { label: t('в работе'), tone: 'info' };
  if (p50 > r.endsOn) return { label: t('под угрозой'), tone: 'danger' };
  return !p85 || p85 > r.endsOn ? { label: t('под риском'), tone: 'warning' } : { label: t('успеваем'), tone: 'success' };
}

/** Дата прогноза — шанс 85%, одна на все экраны. Дальше двух лет не считаем: тогда «позже» лучшей даты. */
export function forecastDay(f: Pick<ReleaseForecast, 'p50' | 'p85'> | null | undefined, now: Date = new Date()): string {
  if (f?.p85) return shortDay(f.p85, now);
  return f?.p50 ? t('позже {v0}', { v0: shortDay(f.p50, now) }) : '';
}

/** Лучший случай — вторая дата, если она отличается. */
export function forecastBest(f: Pick<ReleaseForecast, 'p50' | 'p85'> | null | undefined, now: Date = new Date()): string {
  return f?.p50 && f.p85 && f.p50 !== f.p85 ? t('в лучшем случае {v0}', { v0: shortDay(f.p50, now) }) : '';
}

/** Почему прогноза нет. */
export function forecastGap(f: ReleaseForecast | null): string {
  if (!f || f.historyWeeks < f.minWeeks) return t('для прогноза нужно {v0} недель закрытых задач, есть {v1}', { v0: f?.minWeeks ?? 6, v1: f?.historyWeeks ?? 0 });
  return t('за 12 недель ничего не закрыли — прогноза нет');
}

/** Вторая строка: срок, ход и прогноз; у выпущенного — когда и успели ли. */
export function releaseMeta(r: ReleaseListItem, now: Date): string {
  const size = r.total ? tasksText(r.total) : t('задач нет');
  if (r.releasedAt) {
    const late = r.endsOn ? daysBetween(r.endsOn, localDateInput(r.releasedAt)) : null;
    return [t('выпущен {v0}', { v0: shortDay(r.releasedAt, now) }), size, late === null ? '' : late > 0 ? t('позже срока на {v0}', { v0: daysText(late) }) : t('в срок')].filter(Boolean).join(' · ');
  }
  return [
    r.endsOn ? t('до {v0}', { v0: shortDay(r.endsOn, now) }) : t('без срока'),
    r.state === 'active' && r.total ? t('закрыто {v0} из {v1}', { v0: r.closed, v1: r.total }) : size,
    r.forecast?.p50 && r.closed < r.total ? t('прогноз {v0}', { v0: forecastDay(r.forecast, now) }) : '',
  ].filter(Boolean).join(' · ');
}

export interface ReleaseListGroup { key: 'active' | 'ahead' | 'released' | 'archived'; title: string; items: ReleaseListItem[] }
/** «В работе», «Впереди», «Выпущены»; у сервера незакрытые уже стоят по сроку, выпущенные — последние сверху. */
export function releaseGroups(items: readonly ReleaseListItem[]): ReleaseListGroup[] {
  const of = (...states: Array<ReleaseListItem['state']>): ReleaseListItem[] => items.filter((r) => states.includes(r.state));
  const latest = (list: ReleaseListItem[]): ReleaseListItem[] =>
    list.sort((a, b) => (b.releasedAt ?? b.closedAt ?? '').localeCompare(a.releasedAt ?? a.closedAt ?? ''));
  return ([
    { key: 'active', title: t('В работе'), items: of('active') },
    { key: 'ahead', title: t('Впереди'), items: of('draft', 'planned') },
    { key: 'released', title: t('Выпущены'), items: latest(of('released')) },
    { key: 'archived', title: t('Закрыты без выпуска'), items: latest(of('archived')) },
  ] satisfies ReleaseListGroup[]).filter((g) => g.items.length > 0);
}

/** «1 в работе · 2 впереди · 6 выпущено». */
export function releasesSummary(items: readonly ReleaseListItem[]): string {
  const count = (key: ReleaseListGroup['key']): number => releaseGroups(items).find((g) => g.key === key)?.items.length ?? 0;
  return [[count('active'), t('в работе')], [count('ahead'), t('впереди')], [count('released'), t('выпущено')]]
    .flatMap(([n, word]) => (n ? [`${n} ${word}`] : [])).join(' · ') || t('релизов пока нет');
}
