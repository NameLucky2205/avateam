import { i18n, intlLocale, t } from '@/i18n';
/*
 * Срок действия API-ключей MCP на стороне интерфейса (№60679).
 *
 * Сервер хранит expires_at и сам говорит, в каком состоянии ключ
 * (expiryState), — здесь только выбор срока в форме и подписи к списку.
 * Решение владельца от 16.10.2026: бессрочных новых ключей нет, по умолчанию
 * 90 дней, истекающие (≤14 дней) и истёкшие подсвечиваются.
 */

export type KeyExpiryState = 'active' | 'expiring' | 'expired';

/** Варианты срока в форме: дни или «до даты». */
export type KeyTtlChoice = '30' | '90' | '180' | '365' | 'date';

export const KEY_TTL_CHOICES: ReadonlyArray<{ value: KeyTtlChoice; label: string }> = [
  { value: '30', label: i18n('30 дней') },
  { value: '90', label: i18n('90 дней') },
  { value: '180', label: i18n('180 дней') },
  { value: '365', label: i18n('1 год') },
  { value: 'date', label: i18n('До даты…') },
];

export const DEFAULT_KEY_TTL: KeyTtlChoice = '90';
const MAX_DAYS = 365;
const DAY_MS = 86_400_000;

/** Тело запроса выдачи/продления. */
export type KeyTtlBody = { ttlDays: number } | { expiresOn: string };

/** Выбор в форме → тело запроса; дата не выбрана — null (кнопку не пускаем). */
export function ttlBody(choice: KeyTtlChoice, date: string): KeyTtlBody | null {
  if (choice !== 'date') return { ttlDays: Number(choice) };
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? { expiresOn: date } : null;
}

/** YYYY-MM-DD в местном времени — для min/max поля даты. */
function dayKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Границы поля «до даты»: с завтрашнего дня и не дальше года. */
export function ttlDateBounds(now: Date = new Date()): { min: string; max: string } {
  return {
    min: dayKey(new Date(now.getTime() + DAY_MS)),
    max: dayKey(new Date(now.getTime() + MAX_DAYS * DAY_MS)),
  };
}

/** «15.01.2027» — дата всегда с годом (правило владельца от 12.10.2026). */
export function formatKeyDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Подпись срока для строки списка. */
export function expiryLabel(expiresAt: string | null | undefined, state: KeyExpiryState | undefined): string {
  const date = formatKeyDate(expiresAt);
  if (state === 'expired') return t('истёк {v0}', { v0: date });
  return t('действует до {v0}', { v0: date });
}

/** Классы подсветки: истекающий — янтарный, истёкший — красный. */
export function expiryClass(state: KeyExpiryState | undefined): string {
  if (state === 'expired') return 'text-destructive font-medium';
  if (state === 'expiring') return 'text-status-warning-fg font-medium';
  return 'text-muted-foreground';
}
