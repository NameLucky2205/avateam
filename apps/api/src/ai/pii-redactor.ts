/**
 * Сессионный маскировщик персональных данных (152-ФЗ) для встроенного ИИ-ассистента.
 *
 * Перед отправкой данных во внешний LLM заменяет ПДн (email, телефоны, ИНН, СНИЛС,
 * банковские счета, номера платёжных карт и паспортные данные) на детерминированные
 * в пределах одной сессии плейсхолдеры (`[EMAIL_1]`, `[PHONE_1]`, `[INN_1]` и т.д.),
 * чтобы модель могла сопоставлять сущности между несколькими ответами инструментов,
 * но никогда не видела реальные персональные данные.
 *
 * После получения ответа от модели плейсхолдеры локально восстанавливаются для
 * уже авторизованного пользователя (`viewer`), которому эти данные доступны по RBAC/RLS.
 */

export type PiiType =
  | 'EMAIL'
  | 'PHONE'
  | 'INN'
  | 'SNILS'
  | 'ACCOUNT'
  | 'CARD'
  | 'PASSPORT';

export interface PiiStats {
  /** Всего выполнено подстановок (с учётом повторов одного и того же значения). */
  totalRedacted: number;
  /** Число уникальных значений ПДн, замаскированных в рамках сессии. */
  uniqueValues: number;
  /** Распределение числа подстановок по типам ПДн. */
  byType: Record<string, number>;
}

export interface PiiSession {
  redactText(text: string): string;
  redactJson<T>(value: T): T;
  restoreText(text: string): string;
  restoreJson<T>(value: T): T;
  stats(): PiiStats;
}

type Span = readonly [start: number, end: number];

const PLACEHOLDER_RE = /\[(?:EMAIL|PHONE|INN|SNILS|ACCOUNT|CARD|PASSPORT)_\d+\]/g;

/**
 * Защищённые фрагменты, внутри которых числовые детекторы не должны срабатывать:
 * - уже подставленные плейсхолдеры `[EMAIL_1]` и т.д.;
 * - UUID;
 * - даты и метки времени ISO-8601 (`2026-12-27T10:00:00Z`, `2026-12-27`);
 * - URL-адреса и хэш-маршруты (`https://...`, `#view=...`);
 * - номера записей (`#12345`).
 */
const PROTECTED_NUMERIC_RE = new RegExp(
  [
    String.raw`\[(?:EMAIL|PHONE|INN|SNILS|ACCOUNT|CARD|PASSPORT)_\d+\]`,
    String.raw`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`,
    String.raw`\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?`,
    String.raw`https?:\/\/[^\s"'<>)\]]+`,
    String.raw`#view=[^\s"'<>)\]]+`,
    String.raw`(?<![\p{L}\p{N}_])#\d+(?![\p{L}\p{N}_])`,
  ].join('|'),
  'gu',
);

const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])([A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,24}|xn--[A-Za-z0-9-]{2,}))(?![A-Za-z0-9-]|(?:\.[A-Za-z0-9]))/g;

const RETINA_IMAGE_DOMAIN_RE = /^\d+x\.(?:png|jpe?g|webp|svg|gif|ico)$/i;

const PASSPORT_RE =
  /(?<![\p{L}\p{N}_])(паспорт(?:а|у|ом|е)?\s*(?:РФ)?\s*(?:серия\s*)?[:№]?\s*)(\d{2}\s?\d{2}\s+\d{6})(?!\d)/giu;

const LABELED_ACCOUNT_RE =
  /(?<![\p{L}\p{N}_])((?:account_?number|checking_?account|bank_?account|correspondent_?account|р\/с|к\/с|расч[её]тный\s+сч[её]т|корр(?:\.|еспондентский)?\s+сч[её]т|rs|ks)["']?[\s:№=#-]+["']?)(\d{20})(?!\d)/giu;

const RU_BANK_ACCOUNT_RE = /(?<!\d)((?:407|408|301)\d{17})(?!\d)/g;

const CARD_RE = /(?<!\d)(\d{4}(?:[ -]?\d{4}){3})(?!\d)/g;

const SNILS_RE = /(?<!\d)(\d{3}-\d{3}-\d{3}[\s-]\d{2})(?!\d)/g;

const LABELED_INN_RE =
  /(?<![\p{L}\p{N}_])((?:ИНН(?:\/КПП)?|inn|tax_?id)["']?[\s:№=#-]+["']?)(\d{12}|\d{10})(?!\d)/giu;

const PHONE_RE =
  /(?<![\p{L}\p{N}_+#])((?:\+7(?:[\s-]?\(\d{3}\)[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}|[\s-]\d{3}[\s-]\d{3}[\s-]?\d{2}[\s-]?\d{2}|\d{10}))|(?:8(?:[\s-]?\(\d{3}\)[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}|[\s-]\d{3}[\s-]\d{3}[\s-]\d{2}[\s-]\d{2}|[\s-]\d{3}[\s-]\d{3}[\s-]\d{4}|9\d{9}))|(?:\+\d{1,3}(?:[\s-]?\(\d{2,4}\)[\s-]?\d{2,7}(?:[\s-]?\d{2,4}){0,2}|(?:[\s-]\d{2,6}){2,4}|\d{8,12})))(?![\p{L}\p{N}_])/gu;

const INN_FIELD_NAMES = new Set(['inn', 'taxid', 'tax_id']);
const ACCOUNT_FIELD_NAMES = new Set([
  'accountnumber',
  'account_number',
  'checking_account',
  'checkingaccount',
  'bank_account',
  'bankaccount',
  'correspondent_account',
  'correspondentaccount',
  'rs',
  'ks',
]);
const PASSPORT_FIELD_NAMES = new Set(['passport', 'passport_number', 'passportnumber']);
const SNILS_FIELD_NAMES = new Set(['snils']);

/** Проверка 16-значного номера карты по алгоритму Луна (отсекаем тривиальные 0000...0000). */
export function isValidLuhn(digits: string): boolean {
  if (!/^\d{16}$/.test(digits)) return false;
  if (/^(\d)\1{15}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 16; i++) {
    let d = digits.charCodeAt(i) - 48;
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

function collectSpans(text: string, re: RegExp): Span[] {
  const spans: Span[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    spans.push([m.index, m.index + m[0].length]);
  }
  return spans;
}

function overlapsAny(spans: readonly Span[], start: number, end: number): boolean {
  for (const [s, e] of spans) {
    if (start < e && end > s) return true;
    if (s >= end) break;
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Создать одноразовую сессию маскировки ПДн на один запрос/диалог с LLM.
 */
export function createPiiSession(): PiiSession {
  const valueToToken = new Map<string, string>();
  const tokenToValue = new Map<string, string>();
  const uniqueCounters: Partial<Record<PiiType, number>> = {};
  const redactedByType: Record<string, number> = {};
  let totalRedacted = 0;

  function tokenize(type: PiiType, raw: string): string {
    const key = `${type}:${raw}`;
    let token = valueToToken.get(key);
    if (!token) {
      const idx = (uniqueCounters[type] ?? 0) + 1;
      uniqueCounters[type] = idx;
      token = `[${type}_${idx}]`;
      valueToToken.set(key, token);
      tokenToValue.set(token, raw);
    }
    totalRedacted += 1;
    redactedByType[type] = (redactedByType[type] ?? 0) + 1;
    return token;
  }

  function redactText(text: string): string {
    if (!text) return text;
    let out = text;

    // 1. Email (выполняем первым, чтобы маскировать email даже в query-параметрах и mailto:)
    {
      const protectedSpans = collectSpans(out, PLACEHOLDER_RE);
      out = out.replace(EMAIL_RE, (full, email: string, offset: number) => {
        if (overlapsAny(protectedSpans, offset, offset + full.length)) return full;
        const domain = email.slice(email.indexOf('@') + 1);
        if (RETINA_IMAGE_DOMAIN_RE.test(domain)) return full;
        return tokenize('EMAIL', email);
      });
    }

    // 2. Паспорт РФ в контексте («паспорт РФ 45 12 123456»)
    {
      const protectedSpans = collectSpans(out, PROTECTED_NUMERIC_RE);
      out = out.replace(PASSPORT_RE, (full, prefix: string, value: string, offset: number) => {
        const valStart = offset + prefix.length;
        if (overlapsAny(protectedSpans, valStart, valStart + value.length)) return full;
        return `${prefix}${tokenize('PASSPORT', value)}`;
      });
    }

    // 3. Банковские счета (20 цифр с меткой поля/р/с/к/с или по префиксам 407/408/301)
    {
      const protectedSpans = collectSpans(out, PROTECTED_NUMERIC_RE);
      out = out.replace(LABELED_ACCOUNT_RE, (full, prefix: string, digits: string, offset: number) => {
        const valStart = offset + prefix.length;
        if (overlapsAny(protectedSpans, valStart, valStart + digits.length)) return full;
        return `${prefix}${tokenize('ACCOUNT', digits)}`;
      });
    }
    {
      const protectedSpans = collectSpans(out, PROTECTED_NUMERIC_RE);
      out = out.replace(RU_BANK_ACCOUNT_RE, (full, digits: string, offset: number) => {
        if (overlapsAny(protectedSpans, offset, offset + full.length)) return full;
        return tokenize('ACCOUNT', digits);
      });
    }

    // 4. Платёжные карты (16 цифр с проверкой Луна)
    {
      const protectedSpans = collectSpans(out, PROTECTED_NUMERIC_RE);
      out = out.replace(CARD_RE, (full, rawCard: string, offset: number) => {
        if (overlapsAny(protectedSpans, offset, offset + full.length)) return full;
        const digits = rawCard.replace(/[ -]/g, '');
        if (!isValidLuhn(digits)) return full;
        return tokenize('CARD', rawCard);
      });
    }

    // 5. СНИЛС (XXX-XXX-XXX XX / XXX-XXX-XXX-XX)
    {
      const protectedSpans = collectSpans(out, PROTECTED_NUMERIC_RE);
      out = out.replace(SNILS_RE, (full, snils: string, offset: number) => {
        if (overlapsAny(protectedSpans, offset, offset + full.length)) return full;
        return tokenize('SNILS', snils);
      });
    }

    // 6. ИНН (10 или 12 цифр при наличии контекстной метки ИНН/inn/taxId/tax_id)
    {
      const protectedSpans = collectSpans(out, PROTECTED_NUMERIC_RE);
      out = out.replace(LABELED_INN_RE, (full, prefix: string, digits: string, offset: number) => {
        const valStart = offset + prefix.length;
        if (overlapsAny(protectedSpans, valStart, valStart + digits.length)) return full;
        return `${prefix}${tokenize('INN', digits)}`;
      });
    }

    // 7. Телефоны (РФ +7 / 8 и международные +...)
    {
      const protectedSpans = collectSpans(out, PROTECTED_NUMERIC_RE);
      out = out.replace(PHONE_RE, (full, phone: string, offset: number) => {
        if (overlapsAny(protectedSpans, offset, offset + full.length)) return full;
        const digits = phone.replace(/\D/g, '');
        if (digits.length < 10 || digits.length > 15) return full;
        return tokenize('PHONE', phone);
      });
    }

    return out;
  }

  function redactFieldValue(fieldName: string, value: unknown, seen: WeakSet<object>): unknown {
    const key = fieldName.toLowerCase();
    if (INN_FIELD_NAMES.has(key)) {
      if (typeof value === 'string' && /^\s*(?:\d{10}|\d{12})\s*$/.test(value)) {
        return value.replace(/\d{10,12}/, (digits) => tokenize('INN', digits));
      }
      if (typeof value === 'number' && Number.isInteger(value) && /^(?:\d{10}|\d{12})$/.test(String(value))) {
        return tokenize('INN', String(value));
      }
    }
    if (ACCOUNT_FIELD_NAMES.has(key)) {
      if (typeof value === 'string' && /^\s*\d{20}\s*$/.test(value)) {
        return value.replace(/\d{20}/, (digits) => tokenize('ACCOUNT', digits));
      }
    }
    if (PASSPORT_FIELD_NAMES.has(key)) {
      if (typeof value === 'string' && /^\s*\d{2}\s?\d{2}\s+\d{6}\s*$/.test(value)) {
        return value.replace(/\d{2}\s?\d{2}\s+\d{6}/, (raw) => tokenize('PASSPORT', raw));
      }
    }
    if (SNILS_FIELD_NAMES.has(key)) {
      if (typeof value === 'string' && /^\s*\d{11}\s*$/.test(value)) {
        return value.replace(/\d{11}/, (raw) => tokenize('SNILS', raw));
      }
    }
    return redactAny(value, seen);
  }

  function redactAny(value: unknown, seen: WeakSet<object>): unknown {
    if (typeof value === 'string') return redactText(value);
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return value;
    if (Array.isArray(value)) {
      seen.add(value);
      return value.map((item) => redactAny(item, seen));
    }
    if (isPlainObject(value)) {
      seen.add(value);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = redactFieldValue(k, v, seen);
      }
      return out;
    }
    return value;
  }

  function redactJson<T>(value: T): T {
    return redactAny(value, new WeakSet<object>()) as T;
  }

  function restoreText(text: string): string {
    if (!text || tokenToValue.size === 0 || !text.includes('[')) return text;
    return text.replace(PLACEHOLDER_RE, (token) => tokenToValue.get(token) ?? token);
  }

  function restoreAny(value: unknown, seen: WeakSet<object>): unknown {
    if (typeof value === 'string') return restoreText(value);
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return value;
    if (Array.isArray(value)) {
      seen.add(value);
      return value.map((item) => restoreAny(item, seen));
    }
    if (isPlainObject(value)) {
      seen.add(value);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = restoreAny(v, seen);
      }
      return out;
    }
    return value;
  }

  function restoreJson<T>(value: T): T {
    if (tokenToValue.size === 0) return value;
    return restoreAny(value, new WeakSet<object>()) as T;
  }

  function stats(): PiiStats {
    return {
      totalRedacted,
      uniqueValues: tokenToValue.size,
      byType: { ...redactedByType },
    };
  }

  return { redactText, redactJson, restoreText, restoreJson, stats };
}
