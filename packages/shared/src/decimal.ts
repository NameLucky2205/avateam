/**
 * Числа и деньги в полях записей: одно правило разбора для формы, API, импорта
 * CSV, канбана и агрегатов (GitLab #92, #93, #98).
 *
 * Было четыре правила. Форма — `<input type="number">`: браузер молча выкидывал
 * пробел и запятую, и «1 234,50» превращалось в 123 450 ₽ (в сто раз больше),
 * а «1e5» — в 100 000. Сервер пропускал всё, что `Number()` считал конечным:
 * «1e5», «0x1F», 16-значные суммы. Импорт понимал «1 234,50» (= 1 234,5), но и
 * «1e3». Агрегаты (amount-sql.ts) брали до 15 цифр, а канбан — что угодно через
 * `Number()`: одна сделка на 1,2·10¹⁵ ₽ была в Σ колонки и не была в «Пайплайне».
 *
 * Стало: десятичная запись «как пишут по-русски» — цифры, пробелы между
 * разрядами (обычный, неразрывный, узкий), запятая или точка перед дробной
 * частью, минус впереди. Экспоненты, hex, «Infinity», двух разделителей
 * («1.234,50» — неоднозначно) нет. Целая часть — не длиннее 15 цифр, дробная —
 * не длиннее 6: ровно то, что принимает numericTextSql в amount-sql.ts, — что
 * прошло проверку, то и посчитается в сумме.
 */

import { getLocale, i18n, t } from './i18n/core.js';

/** Целая часть — не длиннее 15 цифр: предел numericTextSql (amount-sql.ts). */
export const DECIMAL_MAX_INT_DIGITS = 15;
/** Дробная часть — не длиннее 6 цифр: предел numericTextSql (amount-sql.ts). */
export const DECIMAL_MAX_FRACTION_DIGITS = 6;
/** Знаков после запятой у денег, если поле не задаёт options.decimals: копейки. */
export const MONEY_DEFAULT_DECIMALS = 2;
/**
 * Верхний предел денежного поля по умолчанию — триллион рублей. Сделки и
 * договоры компании на порядки меньше, а 16-значная «сумма» — всегда опечатка
 * (GitLab #92: 1 234 567 890 123 456 ₽ сломала «Пайплайн» и «Крупнейшие сделки»).
 */
export const MONEY_DEFAULT_MAX = 1_000_000_000_000;

export type DecimalError = 'format' | 'too_long' | 'fraction';
export type DecimalParse =
  | { ok: true; value: number; fractionDigits: number }
  | { ok: false; error: DecimalError };

// \s в JS уже включает неразрывный (U+00A0), узкий неразрывный (U+202F) и
// тонкий (U+2009) пробелы — ими разряды делит toLocaleString('ru-RU').
const SPACES = /\s/g;
const DECIMAL = /^-?(\d+)(?:[.,](\d+))?$/;
// Типографский минус и тире перед числом — тот же минус (копируют из Word).
const MINUS_LIKE = /^[−–—]/;

function parseDecimalText(text: string): DecimalParse | null {
  const s = text.replace(SPACES, '').replace(MINUS_LIKE, '-');
  if (s === '') return null;
  const m = DECIMAL.exec(s);
  if (!m) return { ok: false, error: 'format' };
  const fractionDigits = m[2]?.length ?? 0;
  if (m[1]!.length > DECIMAL_MAX_INT_DIGITS) return { ok: false, error: 'too_long' };
  if (fractionDigits > DECIMAL_MAX_FRACTION_DIGITS) return { ok: false, error: 'fraction' };
  return { ok: true, value: Number(s.replace(',', '.')), fractionDigits };
}

/**
 * Разбор значения числового поля. null — пусто (очистка). Число из JSON
 * проверяется так же, как его запись строкой: 1e21 или 0.1+0.2 с семнадцатью
 * знаками после точки базе не по зубам, как и та же строка.
 */
export function parseDecimal(raw: unknown): DecimalParse | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, error: 'format' };
    if (Math.abs(raw) >= 10 ** DECIMAL_MAX_INT_DIGITS) return { ok: false, error: 'too_long' };
    const text = String(raw);
    // Крошечные дроби JS пишет экспонентой («1e-7») — это больше 6 знаков.
    if (/e/i.test(text)) return { ok: false, error: 'fraction' };
    return parseDecimalText(text);
  }
  if (typeof raw !== 'string') return { ok: false, error: 'format' };
  return parseDecimalText(raw);
}

/** Число из значения поля или null, если это не число по общему правилу. Для сумм и показа. */
export function decimalOrNull(raw: unknown): number | null {
  const parsed = parseDecimal(raw);
  return parsed?.ok ? parsed.value : null;
}

export interface NumberFieldLike {
  key: string;
  name?: string | null;
  type: string;
  options?: unknown;
}

export interface NumberFieldBounds {
  min: number | null;
  max: number | null;
  integer: boolean;
  /** Сколько знаков после запятой допустимо. */
  decimals: number;
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Границы числового поля: заданные в options — главнее; у денег по умолчанию
 * не меньше 0 и не больше триллиона (GitLab #93: «Сумма ежемесячной оплаты»
 * договора принимала −1 и 10¹⁵, потому что min 0 миграция 0165 дала только
 * полю amount). Отрицательные деньги, если где-то нужны, разрешает явный
 * options.min у поля.
 */
export function numberFieldBounds(type: string, options: unknown): NumberFieldBounds {
  const o = (options && typeof options === 'object' ? options : {}) as {
    min?: unknown; max?: unknown; integer?: unknown; decimals?: unknown;
  };
  const money = type === 'money';
  const integer = o.integer === true;
  const ownDecimals = isNumber(o.decimals) && Number.isInteger(o.decimals) && o.decimals >= 0
    ? Math.min(o.decimals, DECIMAL_MAX_FRACTION_DIGITS) : null;
  return {
    min: isNumber(o.min) ? o.min : money ? 0 : null,
    max: isNumber(o.max) ? o.max : money ? MONEY_DEFAULT_MAX : null,
    integer,
    decimals: integer ? 0 : ownDecimals ?? (money ? MONEY_DEFAULT_DECIMALS : DECIMAL_MAX_FRACTION_DIGITS),
  };
}

/** «1000000000000» → «1 000 000 000 000» (ru) / «1,000,000,000,000» (en); не зависит от ICU. */
export function formatDecimalPlain(n: number): string {
  const [int, frac] = String(n).split('.');
  const sign = int!.startsWith('-') ? '-' : '';
  const digits = sign ? int!.slice(1) : int!;
  const isEn = getLocale() === 'en';
  const sep = isEn ? ',' : '\u00a0';
  const dec = isEn ? '.' : ',';
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return `${sign}${grouped}${frac ? `${dec}${frac}` : ''}`;
}

export const DECIMAL_HINT = i18n('цифры, пробелы между разрядами и запятая перед дробной частью, например 1 234,50');

/**
 * Ошибка значения числового поля — один текст для формы и сервера. null —
 * значение годится или пусто (обязательность — отдельная проверка).
 */
export function numberFieldError(field: NumberFieldLike, value: unknown): string | null {
  if (field.type !== 'number' && field.type !== 'money') return null;
  if (value === '' || (typeof value === 'string' && value.trim() === '')) return null;
  const label = field.name || field.key;
  const bounds = numberFieldBounds(field.type, field.options);
  const parsed = parseDecimal(value);
  if (parsed === null) return null;
  if (!parsed.ok) {
    if (parsed.error === 'too_long') {
      const negative = String(value).trim().replace(MINUS_LIKE, '-').startsWith('-');
      if (negative && bounds.min !== null) {
        return t('Поле «{label}» не может быть меньше {min}', { label, min: formatDecimalPlain(bounds.min) });
      }
      return bounds.max !== null
        ? t('Поле «{label}» не может быть больше {max}', { label, max: formatDecimalPlain(bounds.max) })
        : t('Поле «{label}»: слишком большое число — не больше {digits} цифр до запятой', {
            label,
            digits: DECIMAL_MAX_INT_DIGITS,
          });
    }
    if (parsed.error === 'fraction') {
      return bounds.decimals === 0
        ? t('Поле «{label}» должно быть целым числом', { label })
        : t('Поле «{label}»: не больше {decimals} знаков после запятой', { label, decimals: bounds.decimals });
    }
    return t('Поле «{label}» должно быть числом: {hint}', { label, hint: t(DECIMAL_HINT) });
  }
  const n = parsed.value;
  if (bounds.integer && !Number.isInteger(n)) return t('Поле «{label}» должно быть целым числом', { label });
  if (parsed.fractionDigits > bounds.decimals) {
    return bounds.decimals === 0
      ? t('Поле «{label}» должно быть целым числом', { label })
      : t('Поле «{label}»: не больше {decimals} знаков после запятой', { label, decimals: bounds.decimals });
  }
  if (bounds.min !== null && n < bounds.min) {
    return t('Поле «{label}» не может быть меньше {min}', { label, min: formatDecimalPlain(bounds.min) });
  }
  if (bounds.max !== null && n > bounds.max) {
    return t('Поле «{label}» не может быть больше {max}', { label, max: formatDecimalPlain(bounds.max) });
  }
  return null;
}
