// Топологическая сортировка calc-полей по их взаимным зависимостям.
//
// Зависимость: calc-поле A зависит от calc-поля B, если формула A ссылается
// на key B (любым сегментом точечного пути — обычно базой пути).
// Ссылки на НЕ-calc-поля (обычные поля записи, dataTag) графа не образуют.

import { extractIdentifiers } from './identifiers.js';
import { FormulaError } from './types.js';

export interface CalcDef {
  readonly key: string;
  readonly formula: string;
}

export interface TopoResult {
  /** Ключи в порядке вычисления (зависимости раньше зависимых). */
  readonly order: string[];
  /** Ключи, вовлечённые в цикл, либо null если циклов нет. */
  readonly cycle: string[] | null;
}

/**
 * Строит граф зависимостей между calc-полями и топологически сортирует его.
 * При обнаружении цикла возвращает список ключей цикла и частичный order.
 */
export function topoSortCalc(defs: readonly CalcDef[]): TopoResult {
  const keys = defs.map((d) => d.key);
  const keySet = new Set(keys);

  // deps[key] — множество calc-ключей, от которых зависит key.
  const deps = new Map<string, Set<string>>();
  for (const def of defs) {
    deps.set(def.key, dependenciesOf(def, keySet));
  }

  return kahnSort(keys, deps);
}

/** Множество calc-ключей, на которые ссылается формула (кроме самого себя). */
function dependenciesOf(def: CalcDef, calcKeys: ReadonlySet<string>): Set<string> {
  const result = new Set<string>();
  let refs: string[];
  try {
    refs = extractIdentifiers(def.formula);
  } catch (error) {
    // Невалидная формула не образует зависимостей (валидацию делает API).
    if (error instanceof FormulaError) return result;
    throw error;
  }

  for (const ref of refs) {
    // База точечного пути и сам путь могут совпасть с ключом calc-поля.
    const base = ref.split('.')[0] as string;
    if (base !== def.key && calcKeys.has(base)) result.add(base);
    if (ref !== def.key && calcKeys.has(ref)) result.add(ref);
  }
  return result;
}

/**
 * Алгоритм Кана. Узлы без неудовлетворённых зависимостей выводятся первыми
 * (детерминированно — в порядке исходного списка). Оставшиеся узлы образуют цикл.
 */
function kahnSort(keys: readonly string[], deps: Map<string, Set<string>>): TopoResult {
  const remaining = new Set(keys);
  const order: string[] = [];

  let progressed = true;
  while (progressed && remaining.size > 0) {
    progressed = false;
    for (const key of keys) {
      if (!remaining.has(key)) continue;
      const keyDeps = deps.get(key) ?? new Set<string>();
      const ready = [...keyDeps].every((d) => !remaining.has(d));
      if (ready) {
        order.push(key);
        remaining.delete(key);
        progressed = true;
      }
    }
  }

  if (remaining.size > 0) {
    // Оставшиеся ключи — участники цикла(ов). Сохраняем исходный порядок.
    const cycle = keys.filter((k) => remaining.has(k));
    return { order, cycle };
  }

  return { order, cycle: null };
}
