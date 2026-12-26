// Нумерация договоров по правилу шаблона: {серия}-{seq:3}/{yy} → «У-015/26».
//
// Здесь только чистые функции: собрать номер по правилу и разобрать уже
// существующие номера, чтобы счётчик стартовал ПОСЛЕ максимального из них.
// Без этого первый же автоматический номер совпал бы с набранным когда-то
// руками «У-001/26», а по номеру 1С связывает договор со счетами. Сам счётчик
// живёт в базе (UPSERT … RETURNING), входящие номера не перенумеровываются.

/*
 * Правило по умолчанию — без серии: «015/26».
 *
 * Было: '{серия}-{seq:3}/{yy}' при пустой серии по умолчанию. Такое правило без
 * серии номер не выдаёт, а задать серию было негде — в интерфейсе не было
 * настроек шаблона. Итог (аудит 16.10.2026): автонумерация не работала ни у
 * одного шаблона, и образец с {{doc.number}} не формировался вовсе.
 * Стало: правило без серии работает сразу после загрузки шаблона. Серию по
 * умолчанию не придумываем: буква в чужом номере договора («Д-015/26») — это
 * решение организации, а не программы; захотят — зададут в настройках шаблона,
 * и счёт серии начнётся после максимального уже набранного номера с ней.
 */
export const DEFAULT_NUMBER_RULE = '{seq:3}/{yy}';
/** Прежнее правило по умолчанию: так сохранены шаблоны, загруженные до 16.10.2026. */
export const LEGACY_DEFAULT_NUMBER_RULE = '{серия}-{seq:3}/{yy}';
const MAX_RULE_LENGTH = 60;

type Part =
  | { kind: 'literal'; text: string }
  | { kind: 'series' }
  | { kind: 'seq'; width: number }
  | { kind: 'year'; digits: 2 | 4 }
  | { kind: 'month' };

/** month — 1…12, нужен только правилу с {mm}; без него такое правило номер не соберёт. */
export interface NumberParts { readonly series: string; readonly seq: number; readonly year: number; readonly month?: number }
export type RuleCheck = { readonly ok: true } | { readonly ok: false; readonly message: string };

const ALLOWED = 'Можно: {серия}, {seq} или {seq:3}, {mm}, {yy}, {yyyy}.';

function tokenPart(token: string): Part | string {
  if (token === 'серия' || token === 'series') return { kind: 'series' };
  if (token === 'yy' || token === 'гг') return { kind: 'year', digits: 2 };
  if (token === 'yyyy' || token === 'гггг') return { kind: 'year', digits: 4 };
  // Месяц регистрации («02/07-26/РФ»). На счётчик не влияет: порядковый номер
  // сквозной в пределах года, а не месяца (counterYear смотрит только на год).
  if (token === 'mm' || token === 'мм') return { kind: 'month' };
  const seq = /^seq(?::(\d))?$/.exec(token);
  if (seq && seq[1] !== '0') return { kind: 'seq', width: Number(seq[1] ?? 1) };
  return `Неизвестная часть правила {${token}}. ${ALLOWED}`;
}

/** Правило → части; строка — человеческое описание ошибки. */
function parseRule(rule: string): Part[] | string {
  if (rule.length > MAX_RULE_LENGTH) return `Правило номера длиннее ${MAX_RULE_LENGTH} знаков`;
  const parts: Part[] = [];
  const re = /\{([^{}]*)\}|[^{}]+|[{}]/g;
  for (const m of rule.matchAll(re)) {
    if (m[0] === '{' || m[0] === '}') return 'В правиле номера непарная фигурная скобка';
    const part = m[1] === undefined ? { kind: 'literal' as const, text: m[0] } : tokenPart(m[1]);
    if (typeof part === 'string') return part;
    parts.push(part);
  }
  const seqCount = parts.filter((p) => p.kind === 'seq').length;
  if (seqCount === 0) return `В правиле нет порядкового номера {seq:3}. ${ALLOWED}`;
  if (seqCount > 1) return 'Порядковый номер {seq} может стоять в правиле только один раз';
  return parts;
}

export function checkNumberRule(rule: string): RuleCheck {
  const parts = parseRule(rule);
  return typeof parts === 'string' ? { ok: false, message: parts } : { ok: true };
}

function partsOrThrow(rule: string): Part[] {
  const parts = parseRule(rule);
  if (typeof parts === 'string') throw new RangeError(parts);
  return parts;
}

/** Собрать номер. Ширина {seq:3} — минимальная: 1234-й договор не станет 234-м. */
export function formatContractNumber(rule: string, values: NumberParts): string {
  return partsOrThrow(rule).map((part) => {
    if (part.kind === 'literal') return part.text;
    if (part.kind === 'seq') return String(values.seq).padStart(part.width, '0');
    if (part.kind === 'year') return part.digits === 4 ? String(values.year) : String(values.year % 100).padStart(2, '0');
    if (part.kind === 'month') {
      if (!values.month || values.month < 1 || values.month > 12) throw new RangeError('Для номера с {mm} нужна дата договора');
      return String(values.month).padStart(2, '0');
    }
    if (!values.series.trim()) throw new RangeError('Укажите серию номера в настройках шаблона');
    return values.series.trim();
  }).join('');
}

/**
 * Год счётчика. Если года в номере нет, счёт сквозной (год 0): иначе в январе
 * счётчик начался бы заново и выдал номер, который уже есть.
 */
export function counterYear(rule: string, year: number): number {
  return partsOrThrow(rule).some((p) => p.kind === 'year') ? year : 0;
}

/** Набранное руками приводим к одному виду: регистр, пробелы, разные тире. */
function canonical(text: string): string {
  return text.normalize('NFKC').toUpperCase().replace(/Ё/g, 'Е')
    .replace(/[\s  ]+/g, '').replace(/[‐‑‒–—―−]/g, '-');
}

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Разобрать существующий номер по правилу: порядковый номер и год, если есть. */
export function parseContractNumber(rule: string, series: string, number: string): { seq: number; year: number | null } | null {
  const parts = partsOrThrow(rule);
  const pattern = parts.map((part) => {
    if (part.kind === 'literal') return escapeRe(canonical(part.text));
    if (part.kind === 'series') return escapeRe(canonical(series));
    if (part.kind === 'seq') return '(?<seq>\\d{1,9})';
    if (part.kind === 'month') return '(?:0[1-9]|1[0-2])';
    return part.digits === 4 ? '(?<year>\\d{4})' : '(?<year>\\d{2})';
  }).join('');
  const m = new RegExp(`^${pattern}$`).exec(canonical(number));
  if (!m?.groups?.seq) return null;
  const yearText = m.groups.year;
  const year = yearText === undefined ? null : yearText.length === 2 ? 2000 + Number(yearText) : Number(yearText);
  return { seq: Number(m.groups.seq), year };
}

/** Максимальный порядковый номер серии за год среди существующих номеров (0 — нет ни одного). */
export function maxExistingSeq(rule: string, series: string, year: number,
  numbers: ReadonlyArray<string | null | undefined>): number {
  const byYear = counterYear(rule, year) !== 0;
  let max = 0;
  for (const number of numbers) {
    if (typeof number !== 'string') continue;
    const parsed = parseContractNumber(rule, series, number);
    if (!parsed || (byYear && parsed.year !== year)) continue;
    max = Math.max(max, parsed.seq);
  }
  return max;
}

/** Нужна ли правилу серия: без неё номер «-015/26» выдавать нельзя. */
export function ruleNeedsSeries(rule: string): boolean {
  return /\{(?:серия|series)\}/.test(rule);
}

/**
 * Правило, по которому шаблон правда нумерует. Шаблоны, загруженные до
 * 16.10.2026, сохранены с прежним правилом по умолчанию и пустой серией —
 * номер они не выдавали никогда. Такую пару читаем как новое правило по
 * умолчанию: человек правила не выбирал, оно досталось ему от программы.
 * Правило, набранное руками, не трогаем.
 */
export function workingNumberRule(series: string, rule: string): string {
  return !series.trim() && rule === LEGACY_DEFAULT_NUMBER_RULE ? DEFAULT_NUMBER_RULE : rule;
}
