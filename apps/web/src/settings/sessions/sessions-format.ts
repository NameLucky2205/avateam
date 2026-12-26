import { intlLocale, t, tp } from '@/i18n';
// Как показывать сессии: время входа и активности, число сессий (жучок №233).

/**
 * Когда: сегодняшнее — «сегодня, 14:05», остальное — с датой и годом,
 * «19.10.2026, 14:05» (правило владельца: без года только сегодняшнее).
 */
export function sessionTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return t('нет данных');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t('нет данных');
  const loc = intlLocale();
  const time = d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return t('сегодня, {v0}', { v0: time });
  const date = d.toLocaleDateString(loc, { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `${date}, ${time}`;
}

/** «2 сессии», «5 сессий» / «1 session», «5 sessions». */
export function sessionsWord(n: number): string {
  return `${n} ${tp(n, ['сессия', 'сессии', 'сессий'], ['session', 'sessions'])}`;
}
