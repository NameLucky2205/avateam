// Подписи вкладок «Долги» и «Календарь»: даты — ГГГГ-ММ-ДД, как в API.
// Чистые функции — проверяются тестами без браузера.
import type { DebtGroup, DebtSide } from '../api';
import { i18n, t } from '@/i18n';

/** Колонки давности — как AGE_LIMITS сервера: 30, 90, 365 дней. */
export const AGE_LABELS = [i18n('до 30 дней'), i18n('31–90 дней'), i18n('91–365 дней'), i18n('старше года')] as const;
const AGE_LIMITS = [30, 90, 365];

/** Колонка давности по числу дней — та же, что считает сервер. */
export function ageColumn(days: number): number {
  const i = AGE_LIMITS.findIndex((limit) => days <= limit);
  return i === -1 ? AGE_LIMITS.length : i;
}

const GROUPS: Record<DebtSide, Record<DebtGroup, { title: string; hint: string }>> = {
  receivable: {
    customers: { title: i18n('Покупатели'), hint: i18n('Акты и накладные, которые покупатель ещё не оплатил') },
    suppliers: { title: i18n('Авансы поставщикам'), hint: i18n('Мы заплатили, а акта или накладной от поставщика ещё нет') },
    other: { title: i18n('Прочие'), hint: i18n('Расчёты с прочими контрагентами: займы, возвраты, депозиты') },
  },
  payable: {
    suppliers: { title: i18n('Поставщики'), hint: i18n('Акты и накладные поставщиков, которые мы ещё не оплатили') },
    customers: { title: i18n('Авансы покупателей'), hint: i18n('Покупатель заплатил, а акта или накладной ему ещё нет') },
    other: { title: i18n('Прочие'), hint: i18n('Расчёты с прочими контрагентами: займы, возвраты, депозиты') },
  },
};
export const GROUP_ORDER: Record<DebtSide, DebtGroup[]> = {
  receivable: ['customers', 'suppliers', 'other'], payable: ['suppliers', 'customers', 'other'],
};
export const groupTitle = (side: DebtSide, group: DebtGroup): string => t(GROUPS[side][group].title);
export const groupHint = (side: DebtSide, group: DebtGroup): string => t(GROUPS[side][group].hint);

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
  if (overdueDays > 0) return t('просрочен {v0} дн.', { v0: overdueDays });
  return overdueDays === 0 ? t('сегодня') : t('через {v0} дн.', { v0: -overdueDays });
}

/** Доля старше года, в процентах; 0 — долга нет. */
export function oldShare(byAge: readonly number[], amount: number): number {
  return amount > 0 ? Math.round(((byAge[AGE_LABELS.length - 1] ?? 0) / amount) * 100) : 0;
}
