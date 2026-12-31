// Извлечение идентификаторов-ссылок из формулы (для графа зависимостей).
//
// Возвращаются полные точечные пути-ссылки (`dataTag.smeta.total`).
// Имена функций НЕ включаются. Литералы true/false/null — тоже не ссылки.

import type { Node } from './ast.js';
import { parse } from './parser.js';

/** Извлекает уникальные идентификаторы-ссылки из уже разобранного AST. */
export function extractIdentifiersFromNode(ast: Node): string[] {
  const found = new Set<string>();
  collect(ast, found);
  return [...found];
}

/**
 * Уникальные идентификаторы-ссылки формулы (полные точечные пути).
 * Пример: `dataTag.smeta.total + quantity` → ['dataTag.smeta.total', 'quantity'].
 * Бросает FormulaError при синтаксической ошибке.
 */
export function extractIdentifiers(formula: string): string[] {
  return extractIdentifiersFromNode(parse(formula));
}

function collect(node: Node, found: Set<string>): void {
  switch (node.kind) {
    case 'ident':
      found.add(node.name);
      return;
    case 'unary':
      collect(node.arg, found);
      return;
    case 'binary':
    case 'logical':
      collect(node.left, found);
      collect(node.right, found);
      return;
    case 'call':
      // Имя функции — не ссылка; обходим только аргументы.
      for (const arg of node.args) collect(arg, found);
      return;
    default:
      // number | string | bool | null — ссылок не содержат.
      return;
  }
}
