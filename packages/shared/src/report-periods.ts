import { t } from './i18n/core.js';
import { zonedDateStart, zonedParts } from './timezone.js';

export interface ReportPeriod {
  preset: 'all' | 'today' | 'week' | 'month' | 'quarter' | 'custom';
  /** У пользовательского периода обе даты включены, в поясе организации. */
  from?: string;
  to?: string;
  compare?: boolean;
}
export interface ReportWindow { dateFrom: string; dateTo: string; }

const DAY = 86_400_000;
function civil(raw: string | undefined): Date {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(t('Выберите начало и конец периода'));
  const result = new Date(`${raw}T00:00:00Z`);
  if (!Number.isFinite(result.getTime()) || result.toISOString().slice(0, 10) !== raw) {
    throw new Error(t('Укажите существующую дату периода'));
  }
  return result;
}
function move(day: Date, days: number): Date { return new Date(day.getTime() + days * DAY); }
function instant(day: Date, timezone: string): string {
  return zonedDateStart(timezone, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()).toISOString();
}

/** Календарное окно и предыдущее окно: границы сохраняют местные сутки при DST. */
export function reportWindows(period: ReportPeriod | undefined, timezone: string, now = new Date()): { current?: ReportWindow; previous?: ReportWindow } {
  if (!period || period.preset === 'all') return {};
  const p = zonedParts(now, timezone);
  let from = new Date(Date.UTC(p.year, p.month - 1, p.day));
  let to: Date;
  let previousFrom: Date;
  switch (period.preset) {
    case 'today': to = move(from, 1); previousFrom = move(from, -1); break;
    case 'week': {
      from = move(from, -((from.getUTCDay() + 6) % 7));
      to = move(from, 7); previousFrom = move(from, -7); break;
    }
    case 'month':
      from = new Date(Date.UTC(p.year, p.month - 1, 1));
      to = new Date(Date.UTC(p.year, p.month, 1));
      previousFrom = new Date(Date.UTC(p.year, p.month - 2, 1)); break;
    case 'quarter': {
      const month = Math.floor((p.month - 1) / 3) * 3;
      from = new Date(Date.UTC(p.year, month, 1));
      to = new Date(Date.UTC(p.year, month + 3, 1));
      previousFrom = new Date(Date.UTC(p.year, month - 3, 1)); break;
    }
    case 'custom':
      from = civil(period.from); to = move(civil(period.to), 1);
      if (from >= to) throw new Error(t('Конец периода не может быть раньше начала'));
      previousFrom = move(from, -(to.getTime() - from.getTime()) / DAY); break;
  }
  const current = { dateFrom: instant(from, timezone), dateTo: instant(to, timezone) };
  return { current, ...(period.compare ? { previous: { dateFrom: instant(previousFrom, timezone), dateTo: instant(from, timezone) } } : {}) };
}

export function reportChange(current: number, previous: number): { delta: number; percent: number | null } {
  return { delta: current - previous, percent: previous === 0 ? null : (current - previous) / Math.abs(previous) * 100 };
}
