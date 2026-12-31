// Публичные типы движка формул (вычисляемые поля calc).
//
// Значение формулы — узкий безопасный union (число/строка/булево/null).
// NaN и Infinity наружу НЕ выходят: арифметика, дающая нечисловой результат,
// нормализуется в null (см. interpreter.ts).

/** Значение, которое может вернуть формула. */
export type FormulaValue = number | string | boolean | null;

/**
 * Плоско-вложенный объект значений для разрешения идентификаторов.
 * Поддерживает точечные пути: `dataTag.smeta.total` ищется как
 * scope.dataTag.smeta.total.
 */
export type FormulaScope = Record<string, unknown>;

/** Контекст вычисления формулы: часовой пояс и момент «сейчас» для TODAY/NOW. */
export interface FormulaEvalOptions {
  /** IANA-часовой пояс, в котором вычисляется TODAY() (по умолчанию UTC). */
  readonly timeZone?: string;
  /** Точка времени «сейчас» (по умолчанию new Date(); фиксируется в пакетном расчёте). */
  readonly now?: Date;
}

/** Ошибка парсинга / превышения лимитов. На этапе ВЫЧИСЛЕНИЯ не бросается. */
export class FormulaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormulaError';
  }
}

// ─── Лимиты (защита от паталогического ввода) ────────────────────────────────

/** Максимальная длина исходной строки формулы. */
export const MAX_FORMULA_LENGTH = 2000;

/** Максимальное число токенов (и, как следствие, узлов AST). */
export const MAX_TOKENS = 500;

/** Максимальная глубина рекурсии парсера (защита от глубоких скобок). */
export const MAX_PARSE_DEPTH = 100;

/** Максимальная длина строки, порождаемой строковыми операциями формул (защита от OOM). */
export const MAX_FORMULA_STRING_LEN = 10_000;
