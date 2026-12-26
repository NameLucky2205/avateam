import { i18n } from '@/i18n';

// 12 цветов шапки колонки + «без цвета» — как в Weeek (13 вариантов).
// Значения в oklch: hsl(var(--…)) в этом проекте не работает.
export interface ColumnColor {
  key: string;
  label: string;
  value: string | null;
}

export const COLUMN_COLORS: readonly ColumnColor[] = [
  { key: 'none', label: i18n('Без цвета'), value: null },
  { key: 'red', label: i18n('Красный'), value: 'oklch(0.63 0.21 25)' },
  { key: 'orange', label: i18n('Оранжевый'), value: 'oklch(0.70 0.17 55)' },
  { key: 'amber', label: i18n('Янтарный'), value: 'oklch(0.76 0.16 85)' },
  { key: 'green', label: i18n('Зелёный'), value: 'oklch(0.65 0.15 150)' },
  { key: 'teal', label: i18n('Морской'), value: 'oklch(0.65 0.12 190)' },
  { key: 'cyan', label: i18n('Голубой'), value: 'oklch(0.70 0.12 220)' },
  { key: 'blue', label: i18n('Синий'), value: 'oklch(0.60 0.17 260)' },
  { key: 'violet', label: i18n('Фиолетовый'), value: 'oklch(0.58 0.19 290)' },
  { key: 'pink', label: i18n('Розовый'), value: 'oklch(0.68 0.19 350)' },
  { key: 'brown', label: i18n('Коричневый'), value: 'oklch(0.55 0.08 60)' },
  { key: 'slate', label: i18n('Серый'), value: 'oklch(0.55 0.02 260)' },
  { key: 'dark', label: i18n('Тёмный'), value: 'oklch(0.35 0.02 260)' },
];

/** Приоритет — конвенция модуля задач: 1 высокий, 2 средний, 3 низкий. */
export function priorityColor(priority: number | null, frozen = false): string | null {
  if (frozen) return 'oklch(0.60 0.17 260)';
  if (priority === 1) return 'oklch(0.63 0.21 25)';
  if (priority === 2) return 'oklch(0.76 0.16 85)';
  if (priority === 3) return 'oklch(0.65 0.15 150)';
  return null;
}

/**
 * Приоритет карточки — цветная полоса слева: высокий красная, средний жёлтая,
 * низкий зелёная. Фон остаётся спокойным, чтобы цвет карточки не спорил с метками
 * серьёзности (GitLab #402). Замороженная стоит на паузе, поэтому она одна
 * выделена целиком: голубой фон и рамка.
 *
 * --tw-shadow — тень из класса самого элемента: стиль в строке иначе снял бы её.
 */
export function priorityFill(priority: number | null, frozen = false): Record<string, string> {
  const c = priorityColor(priority, frozen);
  if (!c) return {};
  const strip = { boxShadow: `inset 4px 0 0 0 ${c}, var(--tw-shadow, 0 0 #0000)` };
  if (!frozen) return strip;
  return {
    ...strip,
    backgroundColor: `color-mix(in oklab, ${c} 7%, var(--background))`,
    borderColor: `color-mix(in oklab, ${c} 45%, var(--border))`,
  };
}

/**
 * Сколько календарных дней прошло после дня срока; 0 — срок сегодня или впереди.
 *
 * Считали полные сутки от момента срока: задача со сроком вчера в 18:00
 * утром не была просроченной ни на доске, ни в «Моих задачах», хотя в
 * «Задачах» и на «Обзоре» она уже стояла в «Просрочено» (жучок №150).
 * Просрочено — значит день срока прошёл; считаем по местному календарю.
 */
export function overdueDays(dueAt: string | null, now: Date = new Date()): number {
  if (!dueAt) return 0;
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime())) return 0;
  // Через Date.UTC по местным годам/месяцам/дням: переход на летнее время не
  // должен превращать сутки в 23 или 25 часов.
  const dueDay = Date.UTC(due.getFullYear(), due.getMonth(), due.getDate());
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - dueDay) / 86400000));
}

/**
 * Красить ли срок карточки красным.
 *
 * Было (GitLab #152): дата краснела по моменту срока и без взгляда на статус —
 * у сотни выполненных задач закрытой доски сроки горели как просроченные, а
 * у открытой дата краснела в 18:00 дня срока, хотя счётчик «N дней» рядом
 * молчал до следующего дня. Стало одно правило с остальным приложением:
 * просрочено, когда день срока прошёл, и только у незакрытой задачи.
 */
export function isDueOverdue(dueAt: string | null, closed: boolean, now: Date = new Date()): boolean {
  return !closed && overdueDays(dueAt, now) > 0;
}
