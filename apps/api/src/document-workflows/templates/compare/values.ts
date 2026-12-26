// Сверка значений полей: что стоит в окне документа против того, что должно.
//
// Сравнивать как строки нельзя: «7701 234 567» и «7701234567» — один ИНН,
// «12.10.2026» и «12 октября 2026 г.» — одна дата, «120 000,00» и
// «120000 руб.» — одна сумма. Род сравнения берётся из каталога полей.

import { templateFieldByKey } from '@avateam/shared';
import { parseRuDate } from '../../../files/contract-parse.js';
import { toCents } from '../ru-format.js';
import { tokenize, tokensKey } from './tokens.js';

/** Сумма из текста: первые цифры с разделителями разрядов и копейками. */
function moneyOf(text: string): number | null {
  const m = /\d[\d\s  ]*(?:[.,]\d{1,2})?/.exec(text);
  return m ? toCents(m[0].trim()) : null;
}

const textKey = (text: string): string => tokensKey(tokenize(text));

/** Одинаковы ли значения поля с учётом его рода. */
export function sameFieldValue(key: string, expected: string, actual: string): boolean {
  const kind = templateFieldByKey(key)?.kind ?? 'text';
  if (kind === 'digits') {
    const a = expected.replace(/\D/g, '');
    const b = actual.replace(/\D/g, '');
    if (a && b) return a === b;
  }
  if (kind === 'date') {
    const a = parseRuDate(expected);
    const b = parseRuDate(actual);
    if (a && b) return a === b;
  }
  if (kind === 'money') {
    const a = moneyOf(expected);
    const b = moneyOf(actual);
    if (a !== null && b !== null) return a === b;
  }
  return textKey(expected) === textKey(actual);
}

export interface ValueMismatch {
  readonly key: string;
  readonly label: string;
  readonly expected: string;
  readonly actual: string;
}

/**
 * Значения окон, которые расходятся с ожидаемыми. Неизвестное ожидаемое
 * (null или поля нет в снимке) не сверяем: «не знаем» — это не «отличается».
 */
export function valueMismatches(captured: ReadonlyMap<string, readonly string[]>,
  expected: ReadonlyMap<string, string | null>): ValueMismatch[] {
  const out: ValueMismatch[] = [];
  for (const [key, actuals] of captured) {
    const want = expected.get(key);
    if (want === null || want === undefined) continue;
    for (const actual of new Set(actuals)) {
      if (sameFieldValue(key, want, actual)) continue;
      out.push({ key, label: templateFieldByKey(key)?.label ?? key, expected: want, actual });
    }
  }
  return out;
}
