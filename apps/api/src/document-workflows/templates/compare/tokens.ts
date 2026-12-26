// Слова и знаки для сверки текста.
//
// Сравниваем не строки, а последовательности токенов: слово целиком
// (буквы), число целиком (цифры) или один знак. Пробелы токенами не являются —
// поэтому «г. Москва» и «г.Москва», два пробела и неразрывный пробел для
// сверки одинаковы. Почему не diffWords из jsdiff: его разбиение на слова
// рассчитано на латиницу и режет кириллицу по буквам — отличия в договоре
// подсвечивались бы кашей из отдельных букв.
//
// Нормализация прощает то, чего человек в документе не различает или что
// Word меняет сам: регистр, ё/е, виды кавычек и тире, мягкие переносы,
// пробелы внутри «120 000», ведущую нумерацию пунктов (автонумерация Word
// в тексте отсутствует, а в PDF или после копирования она уже текст).

export interface WindowSpec {
  readonly key: string;
  readonly optional: boolean;
}

export interface Token {
  /** Исходный текст токена — для показа человеку. */
  readonly text: string;
  /** Нормализованный — для сравнения. */
  readonly norm: string;
  readonly start: number;
  readonly end: number;
  /** Слово или число, а не знак препинания. */
  readonly word: boolean;
  /** Поле шаблона на месте токена: {{party.inn}}. */
  readonly window?: WindowSpec;
}

const INVISIBLE = /[­​-‏⁠-⁤﻿]/g;
const QUOTES = /[«»„“”‟″〝〞＂'‘’‚‛′`]/g;
const DASHES = /[‐‑‒–—―−﹘﹣－]/g;
const TOKEN = /[\p{L}\p{M}]+|\p{N}+|[^\s\p{L}\p{M}\p{N}]/gu;
const DIGITS = /^\p{N}+$/u;
const GROUP_GAP = /^[    ]$/;

/** Убрать невидимое: мягкий перенос и нулевые пробелы в тексте не видны, а сравнение ломают. */
export function cleanText(text: string): string {
  return text.replace(INVISIBLE, '');
}

export function normalizeToken(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(QUOTES, '"').replace(DASHES, '-');
}

/**
 * «120 000» и «120000» — одно число: группы по три цифры через одиночный
 * пробел склеиваем. Ошибка склейки симметрична — с обеих сторон она одна и та же.
 */
function mergeDigitGroups(tokens: Token[], slice: (from: number, to: number) => string): Token[] {
  const out: Token[] = [];
  for (const token of tokens) {
    const prev = out[out.length - 1];
    if (prev && DIGITS.test(prev.norm) && DIGITS.test(token.norm) && token.norm.length === 3
      && GROUP_GAP.test(slice(prev.end, token.start))) {
      out[out.length - 1] = { ...prev, text: slice(prev.start, token.end), norm: prev.norm + token.norm, end: token.end };
    } else {
      out.push(token);
    }
  }
  return out;
}

/** Токены текста; позиции — в том же тексте (после cleanText). */
export function tokenize(text: string, offset = 0): Token[] {
  const tokens: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const start = offset + (m.index ?? 0);
    const norm = normalizeToken(m[0]);
    tokens.push({ text: m[0], norm, start, end: start + m[0].length, word: /[\p{L}\p{N}]/u.test(m[0]) });
  }
  return mergeDigitGroups(tokens, (from, to) => text.slice(from - offset, to - offset));
}

const isDigits = (t: Token | undefined): boolean => !!t && DIGITS.test(t.norm);

/** Длина ведущей нумерации: «1.», «1.2.», «3.1», «1)», «а)», «(2)», «IV.». */
function numberingLength(tokens: readonly Token[]): number {
  const [a, b, c] = tokens;
  if (isDigits(a)) {
    let i = 1;
    let marked = false;
    while (tokens[i]?.norm === '.' && isDigits(tokens[i + 1])) { i += 2; marked = true; }
    if (tokens[i]?.norm === '.' || tokens[i]?.norm === ')') { i += 1; marked = true; }
    return marked ? i : 0;
  }
  if (a?.word && a.norm.length === 1 && b?.norm === ')') return 2;
  if (a?.norm === '(' && isDigits(b) && c?.norm === ')') return 3;
  if (a && /^[ivxlc]{1,4}$/.test(a.norm) && b?.norm === '.') return 2;
  return 0;
}

/** Отрезать нумерацию пункта. Абзац из одной нумерации («1.») становится пустым. */
export function stripNumbering(tokens: readonly Token[]): Token[] {
  return tokens.slice(numberingLength(tokens));
}

/** Ключ для точного сравнения абзацев: нормализованные токены через пробел. */
export function tokensKey(tokens: readonly Token[]): string {
  return tokens.map((t) => (t.window ? `\u0001${t.window.key}` : t.norm)).join(' ');
}
