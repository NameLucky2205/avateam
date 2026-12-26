import { z } from 'zod';
import type { OnecDocumentSource } from '../integrations/onec.js';

const period = /^(20\d\d|2100)-(0[1-9]|1[0-2])$/;
const ref = z.string().uuid().transform(value => value.toLowerCase())
  .refine(value => value !== '00000000-0000-0000-0000-000000000000');
const header = z.object({
  Ref_Key: ref, Posted: z.literal(true), DeletionMark: z.literal(false),
  Date: z.union([z.string().date(), z.string().datetime({ local: true, offset: true })]),
  ВидОперации: z.enum(['ПеречислениеЗП', 'ПеречислениеЗаработнойПлатыРаботнику']),
  СуммаДокумента: z.number().finite().nonnegative(), ВалютаДокумента_Key: ref,
  Контрагент: z.string().nullish(), Контрагент_Type: z.string().nullish(),
});

// Несколько карточек сотрудника для одного физлица исключают однозначное сопоставление.
function uniqueEmployees(employeePersons: ReadonlyMap<string, string>) {
  const employees = new Map<string, string | null>();
  for (const [employee, person] of employeePersons) {
    const key = ref.safeParse(employee);
    const recipient = ref.safeParse(person);
    if (!key.success || !recipient.success) throw new Error('Invalid 1C payroll bank reference');
    employees.set(recipient.data, employees.has(recipient.data) ? null : key.data);
  }
  return employees;
}

export function payrollBank(
  docs: readonly OnecDocumentSource[], from: string, month: string, employeePersons: ReadonlyMap<string, string>,
  rubRef = process.env.ONEC_ACCOUNTING_RUB_REF,
): { bankPaid: number | null; paid: Map<string, number>; warnings: string[] } {
  if (!period.test(from) || !period.test(month) || from > month) throw new Error('Invalid 1C payroll bank period');
  const paid = new Map<string, number>();
  if (!docs.length) {
    return { bankPaid: null, paid, warnings: ['За этот период в банке нет подтверждённых зарплатных списаний.'] };
  }
  const rub = rubRef?.trim().toLowerCase();
  const employees = uniqueEmployees(employeePersons);
  const seen = new Set<string>();
  let bankPaid = 0;
  let unmatched = false;
  for (const raw of docs) {
    const parsed = header.safeParse(raw);
    if (!parsed.success) throw new Error('Invalid 1C payroll bank document');
    const doc = parsed.data;
    const date = doc.Date.slice(0, 7);
    if (date < from || date > month || seen.has(doc.Ref_Key) || doc.ВалютаДокумента_Key !== rub) {
      throw new Error('Invalid 1C payroll bank snapshot');
    }
    seen.add(doc.Ref_Key);
    const cents = Math.round(doc.СуммаДокумента * 100);
    if (cents / 100 !== doc.СуммаДокумента || !Number.isSafeInteger(bankPaid + cents)) {
      throw new Error('Invalid 1C payroll bank amount');
    }
    bankPaid += cents;

    // В привязке к карточкам оставляем прямые переводы. Разбивка реестров по физлицам выполняется отдельно.
    if (doc.ВидОперации === 'ПеречислениеЗП') continue;
    const recipient = ref.safeParse(doc.Контрагент);
    const employee = doc.Контрагент_Type === 'StandardODATA.Catalog_ФизическиеЛица' && recipient.success
      ? employees.get(recipient.data) : null;
    if (!employee) { unmatched = true; continue; }
    paid.set(employee, (paid.get(employee) ?? 0) + cents);
  }
  const warnings = unmatched
    ? ['Не для всех прямых переводов есть единственная карточка сотрудника с начислениями за период. В расчёте по карточкам такие переводы скрыты.']
    : [];
  return { bankPaid, paid, warnings };
}
