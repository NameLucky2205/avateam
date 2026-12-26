import { z } from 'zod';
import { incomeTaxFields } from '../integrations/onec-payroll-entities.js';
import { words, type Decision } from './bonus-rules.js';

export function checked(value: number): number {
  if (!Number.isSafeInteger(value)) throw new Error('Invalid 1C payroll amount');
  return value;
}

export function cents(value: number): number {
  const result = checked(Math.round(value * 100));
  if (result / 100 !== value) throw new Error('Invalid 1C payroll precision');
  return result;
}

export const plus = (a: number | null, b: number | null) => a === null || b === null ? null : checked(a + b);
export const rubles = (value: number | null) => value === null ? null : value / 100;

export function component(note: Decision) {
  if (note.classification === 'bonus') return 'bonus';
  const name = words(note.title ?? '');
  if (/^(?:оклад|оплата по окладу|повременная оплата труда)(?: |$)/.test(name)) return 'salary';
  if (/^(?:доплата|северная надбавка|процентная надбавка|районный коэффициент|районные северные надбавки)(?: |$)/.test(name)) return 'allowances';
  if (/^компенсация(?: |$)/.test(name)) return 'compensation';
  return 'other';
}

const id = z.guid().transform(x => x.toLowerCase()).refine(x => x !== '00000000-0000-0000-0000-000000000000');
const number = z.union([z.string().regex(/^\d+$/), z.number()]).transform(Number).pipe(z.number().int().safe().positive());
const personal = z.object({ LineNumber: number, ФизическоеЛицо_Key: id }).passthrough();
const withheld = z.object({ LineNumber: number, Сотрудник_Key: id, Результат: z.number().finite() });
const taxRubles = z.union([z.string().regex(/^-?\d+$/), z.number()]).transform(Number).pipe(z.number().int().safe());
const contributionFields = new Set([
  'ФФОМС', 'ТФОМС', 'ФСС', 'ФССНесчастныеСлучаи', 'ПФРДоПредельнойВеличины', 'ПФРСПревышения',
]);
const ignored = new Set(['Ref_Key', 'LineNumber', 'ФизическоеЛицо_Key', 'ДатаПолученияДохода', 'ФиксРасчет']);

function contribution(line: z.infer<typeof personal>) {
  // Несколько представлений одного тарифа в одной строке могут дублировать друг друга.
  // При неизвестной ненулевой графе не выдаём частичную сумму за полную.
  for (const [field, value] of Object.entries(line)) {
    if (!ignored.has(field) && !contributionFields.has(field) && value !== 0 && value !== '0') {
      throw new Error('Unsupported 1C contribution');
    }
  }
  let sum = 0;
  for (const field of contributionFields) sum = checked(sum + cents(z.number().finite().parse(line[field])));
  return sum;
}

function unique<T extends { LineNumber: number }>(lines: T[]) {
  if (new Set(lines.map(l => l.LineNumber)).size !== lines.length) throw new Error('Duplicate 1C payroll detail');
  return lines;
}

export type Charges = { incomeTax: number | null; withheld: number | null; contributions: number | null };
type RawCharges = { НДФЛ?: unknown; Удержания?: unknown; Удержано?: unknown; Взносы?: unknown };

// Сопоставление действует внутри одного документа. У одного физлица могут
// быть разные договоры и карточки сотрудника в разные месяцы.
export function documentCharges(raw: RawCharges, ids: Set<string>, links: ReadonlyMap<string, string>,
  unmatched = new Set<'tax' | 'contributions'>()) {
  if (!ids.size && (raw.Удержано || [raw.НДФЛ, raw.Взносы, raw.Удержания].some(lines =>
    lines != null && (!Array.isArray(lines) || lines.length)))) {
    throw new Error('Unallocated 1C payroll adjustment');
  }
  const values = new Map<string, Charges>();
  const byPerson = new Map<string, string | null>();
  for (const employee of ids) {
    values.set(employee, { incomeTax: 0, withheld: 0, contributions: 0 });
    const person = links.get(employee);
    if (person) byPerson.set(person, byPerson.has(person) ? null : employee);
  }
  function resolve(key: string, allowEmployee = false) {
    const person = byPerson.get(key);
    // В строке удержания реквизит Сотрудник_Key в БП может ссылаться на физлицо.
    const employee = allowEmployee && ids.has(key) ? key : undefined;
    if (person === null || (person && employee && person !== employee) || (!person && !employee)) {
      throw new Error('Unmatched payroll detail');
    }
    return values.get((person ?? employee)!)!;
  }

  // Сначала проверяем все связи. Ошибка в сумме первой строки не должна
  // скрыть корректировку по сотруднику из другого документа в следующих строках.
  let taxLinked = false;
  try {
    let total = 0;
    const taxes = unique(z.array(personal).parse(raw.НДФЛ)).map(line => ({ line, row: resolve(line.ФизическоеЛицо_Key) }));
    const deductions = unique(z.array(withheld).parse(raw.Удержания)).map(line => ({ line, row: resolve(line.Сотрудник_Key, true) }));
    taxLinked = true;
    for (const { line, row } of taxes) {
      for (const field of incomeTaxFields) {
        const amount = checked(taxRubles.parse(line[field]) * 100);
        row.incomeTax = plus(row.incomeTax, amount);
        total = checked(total + amount);
      }
    }
    for (const { line, row } of deductions) {
      const amount = cents(line.Результат);
      row.withheld = plus(row.withheld, amount);
      total = checked(total + amount);
    }
    if (total !== cents(z.number().finite().parse(raw.Удержано))) throw new Error('Inconsistent 1C deductions');
  } catch {
    if (!taxLinked) unmatched.add('tax');
    for (const row of values.values()) row.incomeTax = row.withheld = null;
  }

  let contributionsLinked = false;
  try {
    const lines = unique(z.array(personal).parse(raw.Взносы)).map(line => ({ line, row: resolve(line.ФизическоеЛицо_Key) }));
    contributionsLinked = true;
    for (const { line, row } of lines) {
      row.contributions = plus(row.contributions, contribution(line));
    }
  } catch {
    // У отдельного документа премии раздела взносов нет. Это касается
    // только получателей этой премии, у остальных остаётся расчёт зарплаты.
    if (!contributionsLinked && raw.Взносы != null) unmatched.add('contributions');
    for (const row of values.values()) row.contributions = null;
  }
  return values;
}
