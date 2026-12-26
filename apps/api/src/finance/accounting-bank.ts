import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { OnecReader, OnecDocumentSource } from '../integrations/onec.js';

const ref = z.string().uuid().transform(s => s.toLowerCase());
const nonEmpty = ref.refine(s => s !== '00000000-0000-0000-0000-000000000000');
const header = z.object({
  Ref_Key: nonEmpty, Number: z.string(), Date: z.string(), Posted: z.literal(true), DeletionMark: z.literal(false),
  ВидОперации: z.string(), СуммаДокумента: z.number().finite().nonnegative(), ВалютаДокумента_Key: nonEmpty,
  НазначениеПлатежа: z.string().nullish(), Контрагент: z.string().nullish(), Контрагент_Type: z.string().nullish(),
});

type Direction = 'income' | 'outcome';

function payment(row: OnecDocumentSource, direction: Direction, month: string) {
  const parsed = header.safeParse(row);
  if (!parsed.success) throw new Error('Invalid 1C bank document');
  const doc = parsed.data;
  const date = doc.Date.slice(0, 10);
  if (!date.startsWith(month + '-') || !z.string().date().safeParse(date).success) {
    throw new Error('Unexpected 1C bank date');
  }
  const cents = Math.round(doc.СуммаДокумента * 100);
  if (!Number.isSafeInteger(cents) || cents / 100 !== doc.СуммаДокумента) throw new Error('Invalid 1C bank amount');
  const party = doc.Контрагент_Type?.replace(/^StandardODATA\./, '') === 'Catalog_Контрагенты'
    ? nonEmpty.safeParse(doc.Контрагент) : null;
  return {
    ref: doc.Ref_Key, direction, date, number: doc.Number.trim(), cents, currencyRef: doc.ВалютаДокумента_Key,
    partyRef: party?.success ? party.data : null, purpose: doc.НазначениеПлатежа?.trim() ?? '',
    operation: doc.ВидОперации.replace(/([а-яё])([А-ЯЁ])/g, '$1 $2').trim(),
  };
}

/**
 * Выписку не объединяем с импортом оплат УНФ. Платёж в двух базах может
 * иметь разные ссылки и номера, а у разных платежей могут совпадать суммы.
 * Весь месяц читаем из БП целиком. Повтор ссылки в одном виде документов
 * и неполные страницы отклоняет documentSnapshot до расчёта оборотов.
 */
export async function accountingBankReport(
  reader: OnecReader, month: string, rubRef = process.env.ONEC_ACCOUNTING_RUB_REF,
) {
  const [income, outcome] = await Promise.all([
    reader.accountingBankDocuments('income', month),
    reader.accountingBankDocuments('outcome', month),
  ]);
  const payments = [
    ...income.map(row => payment(row, 'income', month)),
    ...outcome.map(row => payment(row, 'outcome', month)),
  ];
  // Справочник нужен только для подписей. Отказ чтения справочника не
  // отменяет проверенные шапки и суммы, но поиск по названиям будет неполным.
  const refs = [...new Set(payments.flatMap(p => p.partyRef ? [p.partyRef] : []))];
  const names = new Map<string, string>();
  let partyNamesIncomplete = false;
  if (refs.length) {
    try {
      for (const p of await reader.partyTitles('Catalog_Контрагенты', refs)) names.set(p.ref, p.title);
      partyNamesIncomplete = refs.some(key => !names.get(key));
    } catch { partyNamesIncomplete = true; }
  }
  // У техучётки БП может не быть прав на справочник валют. Ни при каких
  // обстоятельствах не считаем незнакомый ключ рублём и не смешиваем валюты.
  const currencies = new Map<string, string>();
  let unknown = 0;
  for (const key of [...new Set(payments.map(p => p.currencyRef))].sort()) {
    currencies.set(key, key === rubRef?.trim().toLowerCase() ? 'RUB' : `Валюта №${++unknown}`);
  }
  const sums = new Map<string, { income: number; outcome: number; count: number }>();
  const rows = payments.map(p => {
    const currency = currencies.get(p.currencyRef)!;
    const sum = sums.get(currency) ?? { income: 0, outcome: 0, count: 0 };
    sum[p.direction] += p.cents;
    if (!Number.isSafeInteger(sum[p.direction])) throw new Error('1C bank total overflow');
    sum.count++;
    sums.set(currency, sum);
    return {
      id: createHash('sha256').update(`${reader.source}|${p.direction}|${p.ref}`).digest('hex'),
      date: p.date, number: p.number, direction: p.direction, amount: p.cents / 100, currency,
      party: p.partyRef ? names.get(p.partyRef) ?? '' : '', purpose: p.purpose, operation: p.operation,
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number, 'ru', { numeric: true }));
  const totals = Array.from(sums, ([currency, sum]) => ({
    currency, income: sum.income / 100, outcome: sum.outcome / 100,
    net: (sum.income - sum.outcome) / 100, count: sum.count,
  }));
  return { source: 'accounting' as const, month, asOf: new Date().toISOString(), totals, rows, partyNamesIncomplete };
}
