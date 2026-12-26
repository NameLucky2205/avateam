import { localDateInput } from './dev-dates';
import type { ProductRelease } from '../api/dev-product-releases';
import type { GoalInput, RoadmapProject } from '../api/dev-roadmap';
import { i18n, intlLocale, t } from '@/i18n';

export const goalStates: Record<GoalInput['state'], string> = {
  planned: i18n('Запланирована'), active: i18n('В работе'), achieved: i18n('Достигнута'), cancelled: i18n('Отменена'),
};
export type Scale = 'months' | 'quarters';
const dayMs = 86_400_000;

/** Позицию определяет календарная дата в местном поясе, длина дня при переходе часов роли не играет. */
export function localDayNumber(value: string): number {
  return Date.parse(localDateInput(value) + 'T00:00:00Z') / dayMs;
}
export function quarterOf(date: Date): string {
  return `${date.getFullYear()}-Q${Math.floor(date.getMonth() / 3) + 1}`;
}
export function timeline(anchor: Date, scale: Scale) {
  const size = scale === 'months' ? 1 : 3;
  const count = scale === 'months' ? 6 : 4;
  const month = scale === 'months' ? anchor.getMonth() - 1 : Math.floor(anchor.getMonth() / 3) * 3 - 3;
  const tick = (i: number) => new Date(anchor.getFullYear(), month + i * size, 1);
  const day = (i: number) => localDayNumber(tick(i).toISOString());
  const firstDay = day(0);
  const days = day(count) - firstDay;
  const x = (v: string) => (localDayNumber(v) - firstDay) / days * 100;
  const ticks = Array.from({ length: count }, (_, i) => ({
    label: scale === 'months'
      ? tick(i).toLocaleDateString(intlLocale(), { month: 'short', year: 'numeric' })
      : t('{v0} кв. {v1}', { v0: Math.floor(tick(i).getMonth() / 3) + 1, v1: tick(i).getFullYear() }),
    x: (day(i) - firstDay) / days * 100,
    width: (day(i + 1) - day(i)) / days * 100,
  }));
  return { ticks, x, days, step: size * count };
}

function shift(value: string, days: number) {
  const date = new Date(value);
  date.setDate(date.getDate() + days);
  return date.toISOString();
}
export function shiftedDates(p: Pick<RoadmapProject, 'startAt' | 'dueAt'>, days: number) {
  if (!p.dueAt || !Number.isSafeInteger(days) || !days) return null;
  return { dueAt: shift(p.dueAt, days), ...(p.startAt ? { startAt: shift(p.startAt, days) } : {}) };
}

export function projectBar(p: Pick<RoadmapProject, 'startAt' | 'dueAt'>, axis: ReturnType<typeof timeline>) {
  if (!p.dueAt) return null;
  const end = axis.x(p.dueAt) + 100 / axis.days;
  const start = p.startAt ? axis.x(p.startAt) : end - 100 / axis.days;
  if (end <= 0 || start >= 100 || start >= end) return null;
  const left = Math.max(0, start);
  return { left: left + '%', width: Math.min(100, end) - left + '%' };
}

/**
 * Полоса релиза продукта на шкале (GitLab #402): правый край стоит точно в день
 * срока, а внутренняя заливка показывает готовность без переноса короткой версии.
 * Привязка к right (при end >= 18%) гарантирует, что min-width растёт влево и не
 * сдвигает визуальный срок вперёд; у самого левого края (< 18%) привязка к left.
 */
export function releaseBar(
  r: Pick<ProductRelease, 'endsOn' | 'percent'>,
  axis: ReturnType<typeof timeline>,
  spanDays = 14,
): { style: { left?: string; right?: string; width: string }; percent: number } | null {
  if (!r.endsOn) return null;
  const endX = axis.x(r.endsOn);
  if (!Number.isFinite(endX) || endX < 0 || endX >= 100) return null;
  const dayWidth = 100 / axis.days;
  const end = Math.min(100, endX + dayWidth);
  const start = Math.max(0, end - Math.max(1, spanDays) * dayWidth);
  const width = Math.max(end - start, dayWidth);
  const percent = Math.max(0, Math.min(100, Math.round(r.percent)));
  const style = end >= 18
    ? { right: `${100 - end}%`, width: `${width}%` }
    : { left: `${start}%`, width: `${width}%` };
  return { style, percent };
}
