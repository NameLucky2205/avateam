// Форматирование значений дашборда «Обзор» (locale-aware, без сторонних библиотек).

import type { OverviewKpi, OverviewPeriod } from '../api';
import { CURRENCY_SYMBOLS, defaultCurrency, formatMoney as formatLocaleMoney } from '../lib/format';
import { getLocale, i18n, intlLocale, t } from '@/i18n';

export function formatNumber(n: number): string {
  return n.toLocaleString(intlLocale(), { maximumFractionDigits: 0 });
}

export function formatMoney(n: number): string {
  const rounded = Math.round(n);
  if (getLocale() === 'en') return formatLocaleMoney(rounded, { fractionDigits: 0 });
  const code = defaultCurrency();
  const symbol = CURRENCY_SYMBOLS[code] ?? code;
  return `${formatNumber(rounded)} ${symbol}`;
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
  return t('было {v0}', { v0: formatKpiValue({ ...kpi, value: kpi.prevValue }) });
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

/** От нулевой базы показываем разницу в единицах самого показателя. */
function fromZero(value: number, format: OverviewKpi['format']): string {
  if (value === 0) return t('без изменений');
  if (format === 'money' && getLocale() === 'en') {
    return formatLocaleMoney(value, { showSign: true, minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }
  const code = defaultCurrency();
  const symbol = CURRENCY_SYMBOLS[code] ?? code;
  const unit = format === 'money' ? ` ${symbol}` : format === 'percent' ? t(' п.п.') : '';
  const locale = intlLocale();
  // Даже одна выигранная сделка из десятков тысяч даёт ненулевую конверсию.
  const amount = Math.abs(value) < 0.01
    ? value.toLocaleString(locale, { maximumSignificantDigits: 2, signDisplay: 'always' })
    : value.toLocaleString(locale, { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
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
  today: i18n('Сегодня'),
  week: i18n('Неделя'),
  month: i18n('Месяц'),
  quarter: i18n('Квартал'),
};

export function periodLabel(period: OverviewPeriod): string {
  return t(PERIOD_LABELS[period]);
}

/** Краткая подпись «vs прошлый период» под дельтой. */
export function previousPeriodLabel(period: OverviewPeriod): string {
  switch (period) {
    case 'today':
      return t('ко вчерашнему дню');
    case 'week':
      return t('к прошлой неделе');
    case 'month':
      return t('к прошлому месяцу');
    case 'quarter':
      return t('к прошлому кварталу');
    default:
      return t('к прошлому периоду');
  }
}

/** Дата дедлайна с цветовой срочностью. */
export function formatDeadline(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' });
}

/** Дата+время для ленты активности. */
export function formatActivityTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(intlLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
