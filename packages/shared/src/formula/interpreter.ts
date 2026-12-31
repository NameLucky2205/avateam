// Интерпретатор AST формулы. Рекурсивно вычисляет значение узла в заданном scope.
//
// БЕЗОПАСНОСТЬ:
//   • Разрешение идентификаторов — только через собственные ключи объекта
//     (Object.prototype.hasOwnProperty). Опасные ключи (__proto__, constructor,
//     prototype) ЗАПРЕЩЕНЫ — обращение к ним даёт null.
//   • Неизвестный идентификатор → null (лениво, без исключения).
//   • Деление на ноль / нечисловые операнды арифметики → null (не Infinity/NaN).
//   • Только рекурсия по дереву, без циклов исполнения.

import type { Node } from './ast.js';
import { MAX_FORMULA_STRING_LEN, type FormulaEvalOptions, type FormulaValue, type FormulaScope } from './types.js';
import {
  FUNCTIONS,
  isFunction,
  toNumberOrNull,
  truthy,
  toStringValue
} from './functions.js';

/** Ключи, обращение к которым запрещено (защита прототипной цепочки). */
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Безопасно разрешает точечный путь в scope.
 * Возвращает null, если путь не найден или встречен запрещённый ключ.
 */
export function resolvePath(path: readonly string[], scope: FormulaScope): FormulaValue {
  let current: unknown = scope;

  for (const segment of path) {
    if (FORBIDDEN_KEYS.has(segment)) return null;
    if (current === null || typeof current !== 'object') return null;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return null;
    current = (current as Record<string, unknown>)[segment];
  }

  return normalizeLeaf(current);
}

/** Нормализует «листовое» значение scope к FormulaValue (прочее → null). */
function normalizeLeaf(value: unknown): FormulaValue {
  if (value === null || value === undefined) return null;
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value as number) ? (value as number) : null;
  if (t === 'string') return value as string;
  if (t === 'boolean') return value as boolean;
  // Объекты/массивы/функции наружу как значение формулы не выпускаем.
  return null;
}

/** Вычисляет AST в значение. На этапе вычисления исключения НЕ бросаются. */
export function evaluateNode(
  node: Node,
  scope: FormulaScope,
  options?: FormulaEvalOptions
): FormulaValue {
  switch (node.kind) {
    case 'number':
      return node.value;
    case 'string':
      return node.value;
    case 'bool':
      return node.value;
    case 'null':
      return null;
    case 'ident':
      return resolvePath(node.path, scope);
    case 'unary':
      return evalUnary(node.op, evaluateNode(node.arg, scope, options));
    case 'logical':
      return evalLogical(node, scope, options);
    case 'binary':
      return evalBinary(
        node.op,
        evaluateNode(node.left, scope, options),
        evaluateNode(node.right, scope, options)
      );
    case 'call':
      return evalCall(node, scope, options);
    default:
      return null;
  }
}

function evalUnary(op: '-' | '!', value: FormulaValue): FormulaValue {
  if (op === '!') return !truthy(value);
  const num = toNumberOrNull(value);
  return num === null ? null : -num;
}

function evalLogical(
  node: Extract<Node, { kind: 'logical' }>,
  scope: FormulaScope,
  options?: FormulaEvalOptions
): FormulaValue {
  // Короткое замыкание: && и || возвращают булев результат.
  const left = evaluateNode(node.left, scope, options);
  if (node.op === '&&') {
    if (!truthy(left)) return false;
    return truthy(evaluateNode(node.right, scope, options));
  }
  if (truthy(left)) return true;
  return truthy(evaluateNode(node.right, scope, options));
}

const COMPARISON_OPS = new Set(['>', '>=', '<', '<=', '==', '!=']);

function evalBinary(op: string, left: FormulaValue, right: FormulaValue): FormulaValue {
  if (op === '+') return evalPlus(left, right);
  if (COMPARISON_OPS.has(op)) return evalComparison(op, left, right);
  return evalArithmetic(op, left, right);
}

/** «+»: конкатенация, если хотя бы один операнд строка; иначе сложение. */
function evalPlus(left: FormulaValue, right: FormulaValue): FormulaValue {
  if (typeof left === 'string' || typeof right === 'string') {
    const ls = toStringValue(left);
    const rs = toStringValue(right);
    if (ls.length + rs.length > MAX_FORMULA_STRING_LEN) return null;
    return ls + rs;
  }
  const a = toNumberOrNull(left);
  const b = toNumberOrNull(right);
  if (a === null || b === null) return null;
  const result = a + b;
  return Number.isFinite(result) ? result : null;
}

function evalArithmetic(op: string, left: FormulaValue, right: FormulaValue): FormulaValue {
  const a = toNumberOrNull(left);
  const b = toNumberOrNull(right);
  if (a === null || b === null) return null;

  let result: number;
  switch (op) {
    case '-':
      result = a - b;
      break;
    case '*':
      result = a * b;
      break;
    case '/':
      if (b === 0) return null; // деление на ноль → null
      result = a / b;
      break;
    case '%':
      if (b === 0) return null; // остаток от деления на ноль → null
      result = a % b;
      break;
    default:
      return null;
  }
  return Number.isFinite(result) ? result : null;
}

function evalComparison(op: string, left: FormulaValue, right: FormulaValue): FormulaValue {
  // Равенство сравнивает значения как есть (строки/числа/булево/null).
  if (op === '==') return looseEqual(left, right);
  if (op === '!=') return !looseEqual(left, right);

  // Порядковые сравнения: числа, иначе лексикографически по строкам.
  const a = toNumberOrNull(left);
  const b = toNumberOrNull(right);
  if (a !== null && b !== null) {
    return compareNumbers(op, a, b);
  }
  const sa = toStringValue(left);
  const sb = toStringValue(right);
  return compareStrings(op, sa, sb);
}

function compareNumbers(op: string, a: number, b: number): boolean {
  if (op === '>') return a > b;
  if (op === '>=') return a >= b;
  if (op === '<') return a < b;
  return a <= b;
}

function compareStrings(op: string, a: string, b: string): boolean {
  if (op === '>') return a > b;
  if (op === '>=') return a >= b;
  if (op === '<') return a < b;
  return a <= b;
}

function looseEqual(left: FormulaValue, right: FormulaValue): boolean {
  if (left === null || right === null) return left === right;
  // Числовое равенство, если оба приводятся к числу; иначе строковое.
  const a = typeof left === 'number' ? left : toNumberOrNull(left);
  const b = typeof right === 'number' ? right : toNumberOrNull(right);
  if (typeof left !== 'string' && typeof right !== 'string' && a !== null && b !== null) {
    return a === b;
  }
  if (a !== null && b !== null && (typeof left === 'number' || typeof right === 'number')) {
    return a === b;
  }
  return toStringValue(left) === toStringValue(right);
}

function evalCall(
  node: Extract<Node, { kind: 'call' }>,
  scope: FormulaScope,
  options?: FormulaEvalOptions
): FormulaValue {
  if (!isFunction(node.name)) return null; // неизвестная функция → null
  const fn = FUNCTIONS[node.name];
  if (!fn) return null;
  const args = node.args.map((arg) => evaluateNode(arg, scope, options));
  return fn(args, options);
}
