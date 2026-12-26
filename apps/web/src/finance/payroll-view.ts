import type { PayrollReport } from '../api';
import { periodLabel } from './money-view';

const currency = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function sum(n: number | null | undefined, delta = false) {
  return n == null ? '—' : (delta && n > 0 ? '+' : '') + currency.format(n) + ' ₽';
}

export function currentPeriod(report: PayrollReport) {
  return periodLabel({ from: report.from ?? report.month, to: report.month });
}
export function previousPeriod(report: PayrollReport) {
  return periodLabel({ from: report.previousFrom ?? report.previousMonth, to: report.previousMonth });
}
