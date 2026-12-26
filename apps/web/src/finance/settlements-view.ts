// Подписи вкладок «Долги» и «Календарь»: даты — ГГГГ-ММ-ДД, как в API.
// Чистые функции — проверяются тестами без браузера.
import type { DebtGroup, DebtSide } from '../api';

/** Колонки давности — как AGE_LIMITS сервера: 30, 90, 365 дней. */
export const AGE_LABELS = ['до 30 дней', '31–90 дней', '91–365 дней', 'старше года'] as const;
const AGE_LIMITS = [30, 90, 365];

/** Колонка давности по числу дней — та же, что считает сервер. */
export function ageColumn(days: number): number {
  const i = AGE_LIMITS.findIndex((limit) => days <= limit);
  return i === -1 ? AGE_LIMITS.length : i;
}

const GROUPS: Record<DebtSide, Record<DebtGroup, { title: string; hint: string }>> = {
  receivable: {
    customers: { title: 'Покупатели', hint: 'Акты и накладные, которые покупатель ещё не оплатил' },
    suppliers: { title: 'Авансы поставщикам', hint: 'Мы заплатили, а акта или накладной от поставщика ещё нет' },
    other: { title: 'Прочие', hint: 'Расчёты с прочими контрагентами: займы, возвраты, депозиты' },
  },
  payable: {
    suppliers: { title: 'Поставщики', hint: 'Акты и накладные поставщиков, которые мы ещё не оплатили' },
    customers: { title: 'Авансы покупателей', hint: 'Покупатель заплатил, а акта или накладной ему ещё нет' },
    other: { title: 'Прочие', hint: 'Расчёты с прочими контрагентами: займы, возвраты, депозиты' },
  },
};
export const GROUP_ORDER: Record<DebtSide, DebtGroup[]> = {
  receivable: ['customers', 'suppliers', 'other'], payable: ['suppliers', 'customers', 'other'],
};
export const groupTitle = (side: DebtSide, group: DebtGroup): string => GROUPS[side][group].title;
export const groupHint = (side: DebtSide, group: DebtGroup): string => GROUPS[side][group].hint;

/** «29.10.2026». */
export function dayLabel(day: string): string {
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}.${m}.${y}` : day;
}

/** «29.10 – 01.11»; через границу года — с годом у обеих дат. */
export function weekLabel(from: string, to: string): string {
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${dayLabel(from)} – ${dayLabel(to)}`;
  return `${dayLabel(from).slice(0, 5)} – ${dayLabel(to).slice(0, 5)}`;
}

/** «просрочен 28 дн.», «сегодня», «через 5 дн.». */
export function dueHint(overdueDays: number): string {
  if (overdueDays > 0) return `просрочен ${overdueDays} дн.`;
  return overdueDays === 0 ? 'сегодня' : `через ${-overdueDays} дн.`;
}

/** Доля старше года, в процентах; 0 — долга нет. */
export function oldShare(byAge: readonly number[], amount: number): number {
  return amount > 0 ? Math.round(((byAge[AGE_LABELS.length - 1] ?? 0) / amount) * 100) : 0;
}
