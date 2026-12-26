// Токенайзер формул. Превращает строку в плоский список токенов.
//
// БЕЗОПАСНОСТЬ: чистый посимвольный разбор, никакого eval/RegExp-инъекций.
// Все распознаваемые символы — заранее перечисленный whitelist.

import { t } from '../i18n/core.js';
import { FormulaError, MAX_FORMULA_LENGTH, MAX_TOKENS } from './types.js';

export type TokenType =
  | 'number'
  | 'string'
  | 'ident'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'eof';

export interface Token {
  readonly type: TokenType;
  /** Сырое значение токена (для number — уже распарсенное число). */
  readonly value: string;
  /** Числовое значение для type==='number'. */
  readonly num?: number;
  /** Позиция в исходной строке (для сообщений об ошибках). */
  readonly pos: number;
}

// Многосимвольные операторы проверяются раньше односимвольных.
const TWO_CHAR_OPS = new Set(['>=', '<=', '==', '!=', '&&', '||']);
const ONE_CHAR_OPS = new Set(['+', '-', '*', '/', '%', '>', '<', '!']);

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

// Идентификатор: буква/подчёркивание в начале; далее буквы/цифры/_/точка.
function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch) || ch === '.';
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * Разбивает формулу на токены. Бросает FormulaError при недопустимом символе,
 * незакрытой строке или превышении лимитов длины/числа токенов.
 */
export function tokenize(formula: string): Token[] {
  if (formula.length > MAX_FORMULA_LENGTH) {
    throw new FormulaError(
      t('Формула слишком длинная: {length} символов (макс {max})', {
        length: formula.length,
        max: MAX_FORMULA_LENGTH,
      })
    );
  }

  const tokens: Token[] = [];
  let i = 0;
  const n = formula.length;

  const push = (token: Token): void => {
    if (tokens.length >= MAX_TOKENS) {
      throw new FormulaError(t('Слишком много токенов в формуле (макс {max})', { max: MAX_TOKENS }));
    }
    tokens.push(token);
  };

  while (i < n) {
    const ch = formula[i] as string;

    if (isSpace(ch)) {
      i += 1;
      continue;
    }

    if (ch === '(') {
      push({ type: 'lparen', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === ')') {
      push({ type: 'rparen', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === ',') {
      push({ type: 'comma', value: ch, pos: i });
      i += 1;
      continue;
    }

    // Строковый литерал в одинарных кавычках. Поддержка экранирования \' и \\.
    if (ch === "'") {
      const start = i;
      i += 1;
      let buf = '';
      let closed = false;
      while (i < n) {
        const c = formula[i] as string;
        if (c === '\\' && i + 1 < n) {
          const next = formula[i + 1] as string;
          buf += next === 'n' ? '\n' : next === 't' ? '\t' : next;
          i += 2;
          continue;
        }
        if (c === "'") {
          closed = true;
          i += 1;
          break;
        }
        buf += c;
        i += 1;
      }
      if (!closed) {
        throw new FormulaError(t('Незакрытая строка в позиции {pos}', { pos: start }));
      }
      push({ type: 'string', value: buf, pos: start });
      continue;
    }

    // Число: целое или с дробной частью. Без экспоненты — она не нужна формулам.
    if (isDigit(ch) || (ch === '.' && isDigit(formula[i + 1] ?? ''))) {
      const start = i;
      while (i < n && isDigit(formula[i] as string)) i += 1;
      if (formula[i] === '.') {
        i += 1;
        while (i < n && isDigit(formula[i] as string)) i += 1;
      }
      const raw = formula.slice(start, i);
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        throw new FormulaError(t('Некорректное число «{raw}» в позиции {pos}', { raw, pos: start }));
      }
      push({ type: 'number', value: raw, num, pos: start });
      continue;
    }

    // Идентификатор (включая точечные пути и имена функций).
    if (isIdentStart(ch)) {
      const start = i;
      while (i < n && isIdentPart(formula[i] as string)) i += 1;
      const raw = formula.slice(start, i);
      if (raw.startsWith('.') || raw.endsWith('.') || raw.includes('..')) {
        throw new FormulaError(t('Некорректный идентификатор «{raw}» в позиции {pos}', { raw, pos: start }));
      }
      push({ type: 'ident', value: raw, pos: start });
      continue;
    }

    // Операторы: сначала двухсимвольные, потом односимвольные.
    const two = formula.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPS.has(ch)) {
      push({ type: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }

    throw new FormulaError(t('Недопустимый символ «{ch}» в позиции {pos}', { ch, pos: i }));
  }

  push({ type: 'eof', value: '', pos: n });
  return tokens;
}
