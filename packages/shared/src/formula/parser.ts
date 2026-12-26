// Рекурсивный парсер (recursive descent) с приоритетами операторов.
//
// Грамматика (по убыванию приоритета связывания снизу вверх):
//   expr      → orExpr
//   orExpr    → andExpr   ( '||' andExpr )*
//   andExpr   → equality  ( '&&' equality )*
//   equality  → relational ( ('=='|'!=') relational )*
//   relational→ additive  ( ('>'|'>='|'<'|'<=') additive )*
//   additive  → multiplicative ( ('+'|'-') multiplicative )*
//   multiplic.→ unary     ( ('*'|'/'|'%') unary )*
//   unary     → ('-'|'!') unary | primary
//   primary   → number | string | ident | call | '(' expr ')' | true|false|null
//
// БЕЗОПАСНОСТЬ: чистая рекурсия по токенам, без обращения к JS-рантайму.
// Глубина рекурсии ограничена MAX_PARSE_DEPTH.

import type {
  Node,
  Identifier,
  CallExpr,
  BinaryExpr,
  LogicalExpr,
  UnaryExpr
} from './ast.js';
import { t } from '../i18n/core.js';
import { tokenize, type Token } from './tokenizer.js';
import { FormulaError, MAX_PARSE_DEPTH } from './types.js';

/** Парсит формулу в AST. Бросает FormulaError при синтаксической ошибке. */
export function parse(formula: string): Node {
  const parser = new Parser(tokenize(formula));
  const node = parser.parseExpression(0);
  parser.expectEof();
  return node;
}

class Parser {
  private readonly tokens: readonly Token[];
  private index = 0;

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.index] as Token;
  }

  private next(): Token {
    const token = this.tokens[this.index] as Token;
    this.index += 1;
    return token;
  }

  expectEof(): void {
    const token = this.peek();
    if (token.type !== 'eof') {
      throw new FormulaError(t('Лишний токен «{value}» в позиции {pos}', { value: token.value, pos: token.pos }));
    }
  }

  private guardDepth(depth: number): void {
    if (depth > MAX_PARSE_DEPTH) {
      throw new FormulaError(t('Превышена максимальная глубина вложенности формулы'));
    }
  }

  parseExpression(depth: number): Node {
    this.guardDepth(depth);
    return this.parseOr(depth);
  }

  private parseOr(depth: number): Node {
    let left = this.parseAnd(depth);
    while (this.peek().type === 'op' && this.peek().value === '||') {
      this.next();
      const right = this.parseAnd(depth);
      left = logical('||', left, right);
    }
    return left;
  }

  private parseAnd(depth: number): Node {
    let left = this.parseEquality(depth);
    while (this.peek().type === 'op' && this.peek().value === '&&') {
      this.next();
      const right = this.parseEquality(depth);
      left = logical('&&', left, right);
    }
    return left;
  }

  private parseEquality(depth: number): Node {
    let left = this.parseRelational(depth);
    while (this.peek().type === 'op' && (this.peek().value === '==' || this.peek().value === '!=')) {
      const op = this.next().value;
      const right = this.parseRelational(depth);
      left = binary(op, left, right);
    }
    return left;
  }

  private parseRelational(depth: number): Node {
    let left = this.parseAdditive(depth);
    while (
      this.peek().type === 'op' &&
      ['>', '>=', '<', '<='].includes(this.peek().value)
    ) {
      const op = this.next().value;
      const right = this.parseAdditive(depth);
      left = binary(op, left, right);
    }
    return left;
  }

  private parseAdditive(depth: number): Node {
    let left = this.parseMultiplicative(depth);
    while (this.peek().type === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value;
      const right = this.parseMultiplicative(depth);
      left = binary(op, left, right);
    }
    return left;
  }

  private parseMultiplicative(depth: number): Node {
    let left = this.parseUnary(depth);
    while (
      this.peek().type === 'op' &&
      (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')
    ) {
      const op = this.next().value;
      const right = this.parseUnary(depth);
      left = binary(op, left, right);
    }
    return left;
  }

  private parseUnary(depth: number): Node {
    const token = this.peek();
    if (token.type === 'op' && (token.value === '-' || token.value === '!')) {
      this.next();
      const arg = this.parseUnary(depth + 1);
      return unary(token.value as '-' | '!', arg);
    }
    return this.parsePrimary(depth);
  }

  private parsePrimary(depth: number): Node {
    const token = this.next();

    switch (token.type) {
      case 'number':
        return { kind: 'number', value: token.num as number };
      case 'string':
        return { kind: 'string', value: token.value };
      case 'lparen': {
        const node = this.parseExpression(depth + 1);
        const close = this.next();
        if (close.type !== 'rparen') {
          throw new FormulaError(t('Ожидалась «)» в позиции {pos}', { pos: close.pos }));
        }
        return node;
      }
      case 'ident':
        return this.parseIdentOrCall(token, depth);
      default:
        throw new FormulaError(
          t('Неожиданный токен «{token}» в позиции {pos}', { token: token.value || token.type, pos: token.pos })
        );
    }
  }

  /** Идентификатор: либо ссылка (ident), либо вызов функции (call). */
  private parseIdentOrCall(token: Token, depth: number): Node {
    // Вызов функции: идентификатор без точек, за которым идёт «(».
    if (this.peek().type === 'lparen' && !token.value.includes('.')) {
      this.next(); // съедаем «(»
      const args: Node[] = [];
      if (this.peek().type !== 'rparen') {
        args.push(this.parseExpression(depth + 1));
        while (this.peek().type === 'comma') {
          this.next();
          args.push(this.parseExpression(depth + 1));
        }
      }
      const close = this.next();
      if (close.type !== 'rparen') {
        throw new FormulaError(t('Ожидалась «)» после аргументов в позиции {pos}', { pos: close.pos }));
      }
      return call(token.value, args);
    }

    // Литералы-слова и ссылка на scope.
    const lower = token.value.toLowerCase();
    if (lower === 'true') return { kind: 'bool', value: true };
    if (lower === 'false') return { kind: 'bool', value: false };
    if (lower === 'null') return { kind: 'null' };

    return identifier(token.value);
  }
}

// ─── Конструкторы узлов (иммутабельные) ──────────────────────────────────────

function identifier(name: string): Identifier {
  return { kind: 'ident', name, path: name.split('.') };
}

function call(name: string, args: Node[]): CallExpr {
  return { kind: 'call', name: name.toUpperCase(), args };
}

function binary(op: string, left: Node, right: Node): BinaryExpr {
  return { kind: 'binary', op, left, right };
}

function logical(op: '&&' | '||', left: Node, right: Node): LogicalExpr {
  return { kind: 'logical', op, left, right };
}

function unary(op: '-' | '!', arg: Node): UnaryExpr {
  return { kind: 'unary', op, arg };
}
