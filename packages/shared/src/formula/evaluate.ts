// Высокоуровневые точки входа движка формул.
//
//   • evaluateFormula — разовое вычисление одной формулы в scope.
//   • computeCalcValues — пакетное вычисление набора calc-полей с учётом
//     взаимных зависимостей (топосорт) и приведением к output.

import type { FormulaEvalOptions, FormulaValue, FormulaScope } from './types.js';
import { parse } from './parser.js';
import { evaluateNode } from './interpreter.js';
import { coerceOutput } from './coerce.js';
import { topoSortCalc, type CalcDef } from './toposort.js';

/**
 * Парсит и вычисляет формулу в заданном scope.
 *   • Синтаксическая ошибка / превышение лимитов → бросает FormulaError.
 *   • Неизвестный идентификатор → null (лениво).
 *   • Деление на ноль / нечисловая арифметика → null.
 */
export function evaluateFormula(
  formula: string,
  scope: FormulaScope,
  options?: FormulaEvalOptions
): FormulaValue {
  const ast = parse(formula); // может бросить FormulaError
  return evaluateNode(ast, scope, options);
}

export interface CalcFieldDef extends CalcDef {
  /** Тип вывода значения (см. coerceOutput). */
  readonly output?: string;
}

/**
 * Вычисляет набор calc-полей в порядке зависимостей.
 * Результат каждого поля записывается обратно в рабочий scope, чтобы
 * зависимые формулы видели значения предшественников. Приводит к output.
 *
 * Устойчивость: циклические или падающие поля дают null (исключения не
 * пробрасываются — валидацию формул выполняет API на этапе сохранения).
 */
export function computeCalcValues(
  defs: readonly CalcFieldDef[],
  baseScope: FormulaScope,
  options?: FormulaEvalOptions
): Record<string, FormulaValue> {
  const byKey = new Map<string, CalcFieldDef>(defs.map((d) => [d.key, d]));
  const { order, cycle } = topoSortCalc(defs);
  const cyclic = new Set(cycle ?? []);

  // Фиксируем момент «сейчас» на весь пакетный расчёт, чтобы соседние поля
  // одной записи видели одинаковый TODAY()/NOW() даже на границе полуночи.
  const evalOptions: FormulaEvalOptions = {
    timeZone: options?.timeZone,
    now: options?.now ?? new Date(),
  };

  // Иммутабельность входа: работаем с поверхностной копией scope.
  const workingScope: FormulaScope = { ...baseScope };
  const result: Record<string, FormulaValue> = {};

  for (const key of order) {
    const def = byKey.get(key);
    if (!def) {
      result[key] = null;
      continue;
    }
    const value = cyclic.has(key) ? null : safeEvaluate(def.formula, workingScope, evalOptions);
    const coerced = coerceOutput(value, def.output);
    result[key] = coerced;
    workingScope[key] = coerced; // предшественник виден зависимым полям
  }

  // Поля из цикла, не попавшие в order, тоже фиксируем как null.
  for (const key of cyclic) {
    if (!(key in result)) result[key] = null;
  }

  return result;
}

/** Вычисляет формулу, гася любые ошибки в null (для пакетного режима). */
function safeEvaluate(
  formula: string,
  scope: FormulaScope,
  options?: FormulaEvalOptions
): FormulaValue {
  try {
    return evaluateFormula(formula, scope, options);
  } catch {
    return null;
  }
}
