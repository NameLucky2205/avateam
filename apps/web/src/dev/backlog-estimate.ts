// Быстрая оценка бэклога списком и пачкой (GitLab #442): пресеты шкал, разбор
// горячих клавиш и вычисление следующей задачи в очереди. Чистые функции без Vue.
import type { BacklogItem } from '../api';
import type { BacklogGroup } from './backlog-rows';
import { FIBONACCI_VALUES, parseEstimate, TSHIRT_SIZES, type EstimateScale } from './estimate-scale';

/** Верхняя граница оценки на сервере (boards-routes.ts estimateSchema). */
export const MAX_ESTIMATE_POINTS = 999;

/** Разобрать пользовательский ввод оценки с проверкой допустимого диапазона 0..999. */
export function parseBacklogEstimate(raw: string, scale: EstimateScale): number | null | 'invalid' {
  const parsed = parseEstimate(raw, scale);
  if (parsed === 'invalid' || parsed === null) return parsed;
  return parsed <= MAX_ESTIMATE_POINTS ? parsed : 'invalid';
}

export interface QuickEstimatePreset {
  /** Клавиша быстрого выбора (1..7). */
  key: string;
  label: string;
  points: number;
}

const NUMBER_PRESETS = [1, 2, 3, 5, 8, 13] as const;

/** Быстрые варианты оценки для строки и массового диалога в зависимости от шкалы. */
export function quickEstimatePresets(scale: EstimateScale): QuickEstimatePreset[] {
  if (scale === 'tshirt') {
    return TSHIRT_SIZES.map((s, i) => ({ key: String(i + 1), label: s.label, points: s.points }));
  }
  if (scale === 'fibonacci') {
    return FIBONACCI_VALUES.map((v, i) => ({ key: String(i + 1), label: String(v), points: v }));
  }
  return NUMBER_PRESETS.map((v, i) => ({ key: String(i + 1), label: String(v), points: v }));
}

/**
 * Общая шкала для массовой оценки: если все выбранные задачи на досках одной
 * шкалы — используем её; при смешении шкал переходим к числам с предупреждением.
 */
export function bulkEstimateScale(
  items: readonly BacklogItem[],
  scaleOf: (item: BacklogItem) => EstimateScale,
): { scale: EstimateScale; mixed: boolean } {
  const scales = new Set(items.map(scaleOf));
  if (scales.size === 1) return { scale: [...scales][0]!, mixed: false };
  return { scale: 'number', mixed: scales.size > 1 };
}

/** Все видимые id задач по текущим группам и лимитам раскрытия. */
export function visibleQueueIds(
  groups: readonly BacklogGroup[],
  limitOf: (key: string) => number,
): number[] {
  const out: number[] = [];
  for (const g of groups) {
    const slice = g.items.slice(0, limitOf(g.key));
    for (const item of slice) out.push(item.id);
  }
  return out;
}

/**
 * На какую задачу перевести выбор при навигации (direction: 1 вниз, -1 вверх).
 * При removeCurrent=true (например, в фильтре «Без оценки», где оценённая задача
 * уходит из списка) выбирает следующую за ней, а если она была последней — предыдущую.
 */
export function nextTaskId(
  ids: readonly number[],
  currentId: number | null,
  direction: 1 | -1,
  removeCurrent = false,
): number | null {
  if (ids.length === 0) return null;
  const idx = currentId == null ? -1 : ids.indexOf(currentId);
  if (idx === -1) return direction === 1 ? ids[0]! : ids[ids.length - 1]!;
  if (removeCurrent) {
    if (idx + 1 < ids.length) return ids[idx + 1]!;
    return idx > 0 ? ids[idx - 1]! : null;
  }
  const target = idx + direction;
  if (target < 0) return ids[0]!;
  if (target >= ids.length) return ids[ids.length - 1]!;
  return ids[target]!;
}

/** Ключ группы, которую нужно дораскрыть, если currentId — её последняя показанная строка. */
export function groupToExpandForNext(
  groups: readonly BacklogGroup[],
  limitOf: (key: string) => number,
  currentId: number | null,
): string | null {
  if (currentId == null) return null;
  for (const g of groups) {
    const limit = limitOf(g.key);
    if (g.items.length <= limit) continue;
    if (g.items[limit - 1]?.id === currentId) return g.key;
  }
  return null;
}

export type QuickKeyAction =
  | { kind: 'move'; dir: 1 | -1 }
  | { kind: 'estimate'; points: number | null }
  | { kind: 'exit' };

/** Разобрать нажатие клавиши в режиме быстрой оценки (вне полей ввода). */
export function parseQuickKey(key: string, scale: EstimateScale, code?: string): QuickKeyAction | null {
  if (key === 'Escape' || code === 'Escape') return { kind: 'exit' };
  if (code === 'KeyJ') return { kind: 'move', dir: 1 };
  if (code === 'KeyK') return { kind: 'move', dir: -1 };
  if (code && /^Digit[1-7]$/.test(code)) {
    const digit = code.slice(5);
    const preset = quickEstimatePresets(scale).find((p) => p.key === digit);
    if (preset) return { kind: 'estimate', points: preset.points };
  }
  const lower = key.toLowerCase();
  if (key === 'ArrowDown' || lower === 'j' || lower === 'о') return { kind: 'move', dir: 1 };
  if (key === 'ArrowUp' || lower === 'k' || lower === 'л') return { kind: 'move', dir: -1 };
  if (key === 'Backspace' || key === 'Delete') return { kind: 'estimate', points: null };
  const preset = quickEstimatePresets(scale).find((p) => p.key === key);
  if (preset) return { kind: 'estimate', points: preset.points };
  return null;
}
