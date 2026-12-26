// Раскладка диаграммы Ганта: порядок строк и положение полосы относительно шкалы.
//
// Чистые функции без Vue — проверяются тестами (gantt-model.test.ts).
//
// Жучок №156: подзадача стояла в общем списке как отдельная задача, не под
// родителем; задача со сроком 01.01.2020 при шкале с сентября 2026 просто
// пропадала с полотна — ни полосы, ни пометки, что срок раньше шкалы.

/** Минимум строки для раскладки: свой номер и номер родителя. */
export interface GanttNode {
  id: number;
  parentId?: number | null;
}

export interface GanttRow<T extends GanttNode> {
  row: T;
  /** Уровень вложенности: 0 — верхний, 1 — подзадача и т. д. */
  depth: number;
}

/** Глубже не вкладываем: дальше отступ съедает колонку названий. */
const MAX_DEPTH = 4;

/**
 * Подзадачи — сразу под родителем, с отступом. Порядок внутри уровня — как
 * пришёл с сервера. Родителя нет среди строк (не попал под фильтр, другой
 * тип) — подзадача остаётся на верхнем уровне: прятать её нельзя.
 * Цикл в данных (A → B → A) не уводит в бесконечность: строку берём один раз.
 */
export function nestByParent<T extends GanttNode>(rows: readonly T[]): GanttRow<T>[] {
  const ids = new Set(rows.map((r) => r.id));
  const children = new Map<number, T[]>();
  const roots: T[] = [];
  for (const r of rows) {
    const parent = r.parentId ?? null;
    if (parent != null && parent !== r.id && ids.has(parent)) {
      children.set(parent, [...(children.get(parent) ?? []), r]);
    } else {
      roots.push(r);
    }
  }
  const out: GanttRow<T>[] = [];
  const seen = new Set<number>();
  const visit = (r: T, depth: number): void => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push({ row: r, depth: Math.min(depth, MAX_DEPTH) });
    for (const child of children.get(r.id) ?? []) visit(child, depth + 1);
  };
  for (const r of roots) visit(r, 0);
  // Строки, до которых обход не дошёл (только циклы), — в конец верхним уровнем.
  for (const r of rows) if (!seen.has(r.id)) visit(r, 0);
  return out;
}

/** Где полоса относительно окна шкалы: дни отсчитываются от первого дня шкалы. */
export type BarPlacement =
  | { kind: 'inside'; offsetDays: number; lengthDays: number; clippedStart: boolean; clippedEnd: boolean }
  | { kind: 'before' }
  | { kind: 'after' };

/**
 * Положение полосы [startDay, endDay] (включительно, в днях от начала шкалы)
 * в окне из windowDays дней. Полоса, задевающая окно, обрезается по его краю;
 * целиком за краем — помечается, чтобы экран показал стрелку с датой.
 */
export function placeBar(startDay: number, endDay: number, windowDays: number): BarPlacement {
  const last = windowDays - 1;
  if (endDay < 0) return { kind: 'before' };
  if (startDay > last) return { kind: 'after' };
  const from = Math.max(startDay, 0);
  const to = Math.min(endDay, last);
  return {
    kind: 'inside',
    offsetDays: from,
    lengthDays: to - from + 1,
    clippedStart: startDay < 0,
    clippedEnd: endDay > last,
  };
}
