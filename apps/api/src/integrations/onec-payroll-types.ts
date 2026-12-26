import { z } from 'zod';

export interface PayrollTypeInfo {
  title: string;
  archived: boolean;
  predefined: string;
  category: string;
  operation: string;
  incomeCategory: string;
  incomeCode: string | null;
}

const chart = 'ChartOfCalculationTypes_Начисления';
const incomes = 'Catalog_ВидыДоходовНДФЛ';
const employees = 'Catalog_Сотрудники';
type Entity = typeof chart | typeof incomes | typeof employees;
type Read = (entity: Entity, query: Record<string, string>) => Promise<string>;
const empty = '00000000-0000-0000-0000-000000000000';
const ref = z.string().uuid().transform(s => s.toLowerCase()).refine(s => s !== empty);
const text = z.string().trim().nullable().transform(value => value ?? '');
const typeSchema = z.object({
  Ref_Key: ref, DeletionMark: z.boolean(), ВАрхиве: z.boolean(),
  Description: text, PredefinedDataName: text, КатегорияНачисленияИлиНеоплаченногоВремени: text,
  ВидОперацииПоЗарплате: text, КатегорияДохода: text, КодДоходаНДФЛ_Key: text,
});
const incomeSchema = z.object({
  Ref_Key: ref, DeletionMark: z.literal(false), Code: z.string().trim().regex(/^\d{4}$/),
});
const page = z.object({ value: z.array(z.unknown()), 'odata.nextLink': z.never().optional(), '@odata.nextLink': z.never().optional() });
const batchSize = 20;

/** Набор ссылок уже известен. Каждая должна встретиться ровно один раз в своей порции. */
async function lookup<T extends { Ref_Key: string }>(
  read: Read, entity: Entity, refs: readonly string[], fields: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>,
) {
  const wanted = [...new Set(refs.map(s => ref.parse(s)))];
  if (wanted.length > 500) throw new Error('1C payroll type safety limit exceeded');
  const result = new Map<string, T>();
  for (let i = 0; i < wanted.length; i += batchSize) {
    const batch = wanted.slice(i, i + batchSize);
    const raw = await read(entity, {
      '$format': 'json', '$select': fields, '$top': String(batch.length + 1),
      '$filter': batch.map(s => "Ref_Key eq guid'" + s + "'").join(' or '),
    });
    let rows: unknown[];
    try { rows = page.parse(JSON.parse(raw)).value; }
    catch { throw new Error('Invalid 1C payroll type page'); }
    if (rows.length !== batch.length) throw new Error('Incomplete 1C payroll type page');
    const pending = new Set(batch);
    for (const rawRow of rows) {
      const row = schema.safeParse(rawRow);
      if (!row.success || !pending.delete(row.data.Ref_Key)) throw new Error('Invalid 1C payroll type');
      result.set(row.data.Ref_Key, row.data);
    }
  }
  return result;
}

// Получатель в выписке — физлицо. Проверяем обратную связь в справочнике,
// включая старые договоры, даже когда в выбранном периоде видна одна карточка.
export async function readUniqueRecipients(base: URL, refs: readonly string[], read: Read) {
  if (!base.pathname.startsWith('/a/ea/')) throw new Error('Invalid 1C payroll source');
  const wanted = [...new Set(refs.map(s => ref.parse(s)))];
  if (wanted.length > 500) throw new Error('1C recipient safety limit exceeded');
  const schema = z.object({ Ref_Key: ref, ФизическоеЛицо_Key: ref });
  const result = new Map<string, string | null>();
  for (let i = 0; i < wanted.length; i += 10) {
    const batch = wanted.slice(i, i + 10);
    const raw = await read(employees, {
      '$format': 'json', '$select': 'Ref_Key,ФизическоеЛицо_Key', '$top': '101',
      '$filter': batch.map(s => "ФизическоеЛицо_Key eq guid'" + s + "'").join(' or '),
    });
    const rows = page.parse(JSON.parse(raw)).value;
    if (rows.length >= 101) throw new Error('Incomplete 1C recipient page');
    for (const rawRow of rows) {
      const row = schema.parse(rawRow);
      const key = row.ФизическоеЛицо_Key;
      if (!batch.includes(key)) throw new Error('Unexpected 1C recipient');
      result.set(key, result.has(key) ? null : row.Ref_Key);
    }
  }
  return result;
}

export async function readPayrollPeople(base: URL, refs: readonly string[], read: Read) {
  if (!base.pathname.startsWith('/a/ea/')) throw new Error('Invalid 1C payroll source');
  const person = z.object({ Ref_Key: ref, ФизическоеЛицо_Key: z.string().uuid().transform(value => value.toLowerCase()) });
  const rows = await lookup(read, employees, refs, 'Ref_Key,ФизическоеЛицо_Key', person);
  const links = new Map<string, string>();
  for (const [id, row] of rows) if (row.ФизическоеЛицо_Key !== empty) links.set(id, row.ФизическоеЛицо_Key);
  return links;
}

export async function readPayrollTypes(base: URL, refs: readonly string[], read: Read) {
  if (!base.pathname.startsWith('/a/ea/')) throw new Error('Invalid 1C payroll source');
  const rows = await lookup(read, chart, refs, Object.keys(typeSchema.shape).join(','), typeSchema);
  const types = new Map<string, PayrollTypeInfo>();
  const taxByType = new Map<string, string>();
  for (const [id, row] of rows) {
    // Архивные виды нужны для прошлых расчётов. По удалённому виду классификацию не выводим.
    if (row.DeletionMark) continue;
    types.set(id, {
      title: row.Description, archived: row.ВАрхиве, predefined: row.PredefinedDataName, category: row.КатегорияНачисленияИлиНеоплаченногоВремени,
      operation: row.ВидОперацииПоЗарплате, incomeCategory: row.КатегорияДохода, incomeCode: null,
    });
    const tax = row.КодДоходаНДФЛ_Key;
    if (tax && tax !== empty) taxByType.set(id, tax.toLowerCase());
  }
  try {
    const taxes = await lookup(read, incomes, [...taxByType.values()], Object.keys(incomeSchema.shape).join(','), incomeSchema);
    for (const [id, tax] of taxByType) types.get(id)!.incomeCode = taxes.get(tax)!.Code;
    return { types, taxUnavailable: false };
  } catch {
    // Недоступный справочник доходов не отменяет чтение самих начислений.
    return { types, taxUnavailable: true };
  }
}
