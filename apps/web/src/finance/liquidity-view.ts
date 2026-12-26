// Подписи вкладки «Хватит ли денег» простыми словами. Чистые функции — проверяются тестами без браузера.
import type { LiquidityIssue } from '../api';
import { t } from '@/i18n';

/** Обычные ориентиры: абсолютная ликвидность — от 0,2, быстрая — от 1, текущая — от 1,5. */
export const NORMS = { absolute: 0.2, quick: 1, current: 1.5 } as const;

/** 0,28 → «28%». */
export const percent = (ratio: number | null): string => (ratio === null ? '—' : `${Math.round(ratio * 100)}%`);

/** Цвет показателя: дотягивает до ориентира — спокойный, нет — предупреждение. */
export function tone(ratio: number | null, norm: number): 'ok' | 'low' | 'none' {
  if (ratio === null) return 'none';
  return ratio >= norm ? 'ok' : 'low';
}

/** Список «Не закрыто в 1С» текстом — чтобы переслать бухгалтеру. */
export function issuesText(issues: readonly LiquidityIssue[], today: string, money: (v: number) => string): string {
  const [y, m, d] = today.split('-');
  const lines = issues.map((i, n) => `${n + 1}. ${i.title} — ${money(i.amount)} ₽. ${i.action}.`);
  return [t('Что не закрыто в 1С на {v0}.{v1}.{v2}:', { v0: d, v1: m, v2: y }), ...lines].join('\n');
}
