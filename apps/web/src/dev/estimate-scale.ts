// Шкала оценки задач на доске: число / Фибоначчи / размеры XS–XL (GitLab #156).
// В базе оценка всегда хранится числом, чтобы сгорание (buildBurn) и отчёты
// считались одинаково при любой шкале.

import type { EstimateScale } from '../api/boards';
import { i18n, t } from '@/i18n';

export type { EstimateScale };

export interface EstimateOption {
  label: string;
  points: number;
}

export const ESTIMATE_SCALE_OPTIONS: ReadonlyArray<{ value: EstimateScale; label: string; hint: string }> = [
  { value: 'number', label: i18n('Число'), hint: i18n('Произвольное число очков') },
  { value: 'fibonacci', label: i18n('Фибоначчи'), hint: '1, 2, 3, 5, 8, 13, 21' },
  { value: 'tshirt', label: i18n('Размеры XS–XL'), hint: 'XS (1), S (2), M (3), L (5), XL (8)' },
];

export const FIBONACCI_VALUES = [1, 2, 3, 5, 8, 13, 21] as const;

export const TSHIRT_SIZES: ReadonlyArray<EstimateOption> = [
  { label: 'XS', points: 1 },
  { label: 'S', points: 2 },
  { label: 'M', points: 3 },
  { label: 'L', points: 5 },
  { label: 'XL', points: 8 },
];

export const TSHIRT_POINTS: Readonly<Record<string, number>> = {
  XS: 1,
  S: 2,
  M: 3,
  L: 5,
  XL: 8,
};

const TSHIRT_LABEL_BY_POINTS = new Map<number, string>(
  TSHIRT_SIZES.map((s) => [s.points, s.label]),
);

const FIBONACCI_SET = new Set<number>(FIBONACCI_VALUES);

/** Нормализовать значение шкалы доски (старые ответы без поля → 'number'). */
export function estimateScaleOf(raw: string | null | undefined): EstimateScale {
  if (raw === 'fibonacci' || raw === 'tshirt') return raw;
  return 'number';
}

/** Варианты выбора для пикера оценки; для свободного числа — пусто (используется input). */
export function estimatePickerOptions(scale: EstimateScale): ReadonlyArray<EstimateOption> {
  if (scale === 'fibonacci') return FIBONACCI_VALUES.map((v) => ({ label: String(v), points: v }));
  if (scale === 'tshirt') return TSHIRT_SIZES;
  return [];
}

/**
 * Подпись оценки для карточки и панели.
 * Для tshirt: 3 → 'M'; если значение нестандартное (осталось от другой шкалы),
 * возвращаем число строкой, чтобы оценка не пропала.
 */
export function formatEstimate(points: number | null | undefined, scale: EstimateScale = 'number'): string {
  if (points == null || !Number.isFinite(points)) return '';
  if (scale === 'tshirt') {
    return TSHIRT_LABEL_BY_POINTS.get(points) ?? String(points);
  }
  return String(points);
}

/** Подсказка оценки: для размеров показываем и букву, и эквивалент в очках. */
export function estimateTooltip(points: number | null | undefined, scale: EstimateScale = 'number'): string {
  if (points == null || !Number.isFinite(points)) return t('Оценка не задана');
  if (scale === 'tshirt') {
    const size = TSHIRT_LABEL_BY_POINTS.get(points);
    return size ? t('Оценка: {v0} ({v1} оч.)', { v0: size, v1: points }) : t('Оценка: {v0} оч.', { v0: points });
  }
  return t('Оценка: {v0} оч.', { v0: points });
}

/**
 * Разобрать ввод оценки в число очков для БД.
 * Пустая строка → null (снять оценку), некорректный ввод → 'invalid'.
 */
export function parseEstimate(raw: string, scale: EstimateScale = 'number'): number | null | 'invalid' {
  const s = raw.trim();
  if (s === '') return null;
  if (scale === 'tshirt') {
    const upper = s.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(TSHIRT_POINTS, upper)) {
      return TSHIRT_POINTS[upper]!;
    }
    const n = Number(s.replace(',', '.'));
    if (Number.isFinite(n) && TSHIRT_LABEL_BY_POINTS.has(n)) return n;
    return 'invalid';
  }
  const n = Number(s.replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return 'invalid';
  if (scale === 'fibonacci') {
    return FIBONACCI_SET.has(n) ? n : 'invalid';
  }
  return n;
}
