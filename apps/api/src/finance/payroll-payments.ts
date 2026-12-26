import { z } from 'zod';
import type { OnecDocumentSource } from '../integrations/onec.js';
import type { PayrollPosting } from '../integrations/onec-payroll-ledger.js';
import { cents, checked } from './payroll-detail.js';

const ref = z.guid().transform(value => value.toLowerCase())
  .refine(value => value !== '00000000-0000-0000-0000-000000000000');
const statementRef = z.object({
  Ведомость: ref, Ведомость_Type: z.literal('StandardODATA.Document_ВедомостьНаВыплатуЗарплатыВБанк'),
});
const statement = statementRef.extend({
  LineNumber: z.union([z.string().regex(/^\d+$/), z.number()]).transform(Number).pipe(z.number().int().safe().positive()),
  СуммаПлатежа: z.number().finite().positive().refine(n => Number.isSafeInteger(Math.round(n * 100)) && Math.round(n * 100) / 100 === n),
});
type Payment = { date: string; kind: 'direct' | 'statement'; amount: number; statements: number };

// Повтор проверяем до распределения, чтобы не отдать деньги первому из двух
// списаний по одной ведомости. В шапке ссылка может дублировать строку.
function statementUses(docs: readonly OnecDocumentSource[]) {
  const uses = new Map<string, number>();
  for (const doc of docs) {
    if (doc.ВидОперации !== 'ПеречислениеЗП' || !Array.isArray(doc.ПеречислениеЗаработнойПлаты)) continue;
    for (const raw of doc.ПеречислениеЗаработнойПлаты) {
      const row = statementRef.safeParse(raw);
      if (row.success) {
        const key = row.data.Ведомость;
        uses.set(key, (uses.get(key) ?? 0) + 1);
      }
    }
  }
  return uses;
}

function statementCount(doc: OnecDocumentSource, amount: number, uses: ReadonlyMap<string, number>) {
  const rows = z.array(statement).nonempty().safeParse(doc.ПеречислениеЗаработнойПлаты);
  if (!rows.success) return null;
  const seen = new Set<number>();
  let rest = amount;
  for (const row of rows.data) {
    if (seen.has(row.LineNumber) || uses.get(row.Ведомость) !== 1) return null;
    seen.add(row.LineNumber);
    rest -= cents(row.СуммаПлатежа);
    if (rest < 0) return null;
  }
  return rest === 0 ? seen.size : null;
}

function distribute(doc: OnecDocumentSource, entries: PayrollPosting[], amount: number, date: string) {
  const org = ref.safeParse(doc.Организация_Key);
  if (!org.success || !entries.length) return null;
  let recipient: string | undefined;
  if (doc.ВидОперации === 'ПеречислениеЗаработнойПлатыРаботнику') {
    const person = ref.safeParse(doc.Контрагент);
    if (doc.Контрагент_Type !== 'StandardODATA.Catalog_ФизическиеЛица' || !person.success) return null;
    recipient = person.data;
  } else if (doc.ВидОперации !== 'ПеречислениеЗП') return null;

  const seen = new Set<number>();
  const totals = new Map<string, number>();
  let rest = amount;
  for (const entry of entries) {
    if (seen.has(entry.line) || entry.date !== date || entry.organization !== org.data
      || (recipient && entry.person !== recipient) || entry.amount <= 0 || entry.amount > rest) return null;
    seen.add(entry.line);
    rest -= entry.amount;
    totals.set(entry.person, checked((totals.get(entry.person) ?? 0) + entry.amount));
  }
  return rest === 0 ? totals : null;
}

// На входе проверенные payrollBank списания и активные проводки Дт 70 Кт 51.
// Единица сверки — целое списание. Разбивку по людям дают только проводки.
export function matchPayments(docs: readonly OnecDocumentSource[], postings: readonly PayrollPosting[], bankTotal: number) {
  const uses = statementUses(docs);
  const byRecorder = new Map<string, PayrollPosting[]>();
  for (const entry of postings) {
    const group = byRecorder.get(entry.recorder) ?? [];
    group.push(entry);
    byRecorder.set(entry.recorder, group);
  }

  const people = new Map<string, Payment[]>();
  let matchedDocuments = 0, statementDocuments = 0, statements = 0, direct = 0, byStatement = 0;
  for (const doc of docs) {
    if (typeof doc.СуммаДокумента !== 'number' || typeof doc.Date !== 'string') continue;
    const date = doc.Date.slice(0, 10);
    const amount = cents(doc.СуммаДокумента);
    const count = doc.ВидОперации === 'ПеречислениеЗП' ? statementCount(doc, amount, uses) : 0;
    if (count === null) continue;
    const totals = distribute(doc, byRecorder.get(doc.Ref_Key.toLowerCase()) ?? [], amount, date);
    if (!totals) continue;
    for (const [person, value] of totals) {
      const payments = people.get(person) ?? [];
      payments.push({ date, kind: count ? 'statement' : 'direct', amount: value, statements: count });
      people.set(person, payments);
    }
    matchedDocuments++;
    if (count) {
      statementDocuments++;
      statements += count;
      byStatement = checked(byStatement + amount);
    } else direct = checked(direct + amount);
  }
  const matched = checked(direct + byStatement);
  if (matched > bankTotal) throw new Error('Invalid 1C payroll bank total');
  return { matched, unallocated: checked(bankTotal - matched), matchedDocuments, statementDocuments, statements, direct, byStatement, people };
}
