// Публичный API движка вычисляемых полей (формул).
//
// БЕЗОПАСНОСТЬ: чистый токенайзер + AST + интерпретатор. Никакого eval,
// new Function, vm или обращения к JS-рантайму/прототипам. Без внешних
// зависимостей. Опасные идентификаторы (__proto__/constructor/prototype)
// при вычислении дают null.

export type { FormulaEvalOptions, FormulaValue, FormulaScope } from './types.js';
export { FormulaError, MAX_FORMULA_STRING_LEN } from './types.js';
export type { Node as FormulaNode } from './ast.js';

export { parse } from './parser.js';
export { evaluateNode } from './interpreter.js';
export { evaluateFormula, computeCalcValues } from './evaluate.js';
export type { CalcFieldDef } from './evaluate.js';

export { extractIdentifiers, extractIdentifiersFromNode } from './identifiers.js';
export { coerceOutput } from './coerce.js';
export { topoSortCalc } from './toposort.js';
export type { CalcDef, TopoResult } from './toposort.js';
