// Форматирование значений дашборда «Обзор» (ru-RU, без сторонних библиотек).

import type { OverviewKpi, OverviewPeriod } from '../api';

const NF = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

export function formatNumber(n: number): string {
  return NF.format(n);
}

export function formatMoney(n: number): string {
  return `${NF.format(Math.round(n))} ₽`;
}

export function formatPercent(n: number): string {
  return `${Math.round(n)}%`;
}

/** Значение KPI в человекочитаемом виде по его формату. */
export function formatKpiValue(kpi: OverviewKpi): string {
  // null — считать нечего (за период не закрылось ни одной сделки). Ноль в этом
  // месте читается как «конверсия провалена», хотя базы расчёта просто нет.
  if (kpi.value === null) return '—';
  switch (kpi.format) {
    case 'money':
      return formatMoney(kpi.value);
    case 'percent':
      return formatPercent(kpi.value);
    case 'number':
    default:
      return formatNumber(kpi.value);
  }
}

/**
 * База сравнения рядом с процентом: «было 7». Без неё «+57%» одинаковые в
 * разных периодах нечем было проверить (жучок №203).
 */
export function formatKpiBase(kpi: OverviewKpi): string {
  if (kpi.prevValue === null || kpi.prevValue === undefined) return '';
  return `было ${formatKpiValue({ ...kpi, value: kpi.prevValue })}`;
}

export interface DeltaInfo {
  /** Относительное изменение в процентах. При нулевой базе оно не определено. */
  percent: number | null;
  direction: 'up' | 'down' | 'flat';
  /** Для просрочек рост считается ухудшением. */
  positive: boolean;
  label: string;
  show: boolean;
}

const ABSOLUTE_DELTA = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });

/** От нулевой базы показываем разницу в единицах самого показателя. */
function fromZero(value: number, format: OverviewKpi['format']): string {
  if (value === 0) return 'без изменений';
  const unit = format === 'money' ? ' ₽' : format === 'percent' ? ' п.п.' : '';
  // Даже одна выигранная сделка из десятков тысяч даёт ненулевую конверсию.
  const amount = Math.abs(value) < 0.01
    ? value.toLocaleString('ru-RU', { maximumSignificantDigits: 2, signDisplay: 'always' })
    : ABSOLUTE_DELTA.format(value);
  return amount + unit;
}

export function computeDelta(kpi: OverviewKpi): DeltaInfo {
  const { value, prevValue } = kpi;
  if (value === null || prevValue == null) {
    return { percent: null, direction: 'flat', positive: false, label: '—', show: false };
  }
  const percent = prevValue === 0 ? null : Math.round(((value - prevValue) / Math.abs(prevValue)) * 100);
  const delta = percent ?? value;
  const direction = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
  return {
    percent,
    direction,
    positive: direction === 'flat' || (kpi.invertDelta ? delta < 0 : delta > 0),
    label: percent === null ? fromZero(value, kpi.format) : `${percent > 0 ? '+' : ''}${percent}%`,
    show: true,
  };
}

const PERIOD_LABELS: Record<OverviewPeriod, string> = {
  today: 'Сегодня',
  week: 'Неделя',
  month: 'Месяц',
  quarter: 'Квартал',
};

export function periodLabel(period: OverviewPeriod): string {
  return PERIOD_LABELS[period];
}

/** Краткая подпись «vs прошлый период» под дельтой. */
export function previousPeriodLabel(period: OverviewPeriod): string {
  switch (period) {
    case 'today':
      return 'ко вчерашнему дню';
    case 'week':
      return 'к прошлой неделе';
    case 'month':
      return 'к прошлому месяцу';
    case 'quarter':
      return 'к прошлому кварталу';
    default:
      return 'к прошлому периоду';
  }
}

/** Дата дедлайна с цветовой срочностью. */
export function formatDeadline(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

/** Дата+время для ленты активности. */
export function formatActivityTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
