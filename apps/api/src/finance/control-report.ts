import { z } from 'zod';
import type { OnecReader } from '../integrations/onec.js';
import { currencyIsoByRef } from '../integrations/onec-payments.js';
import {
  checkDocuments, checkRecurring, hash, reconcile,
  type ControlFinding, type ControlPayment, type ControlReceipt,
} from './control-rules.js';

const zero = '00000000-0000-0000-0000-000000000000';
const ref = z.string().uuid().transform(s => s.toLowerCase());
const key = ref.refine(s => s !== zero);
const optionalRef = z.union([ref, z.literal('')]).transform(s => !s || s === zero ? null : s);
const cents = z.number().finite().refine(n => Number.isSafeInteger(Math.round(n * 100)) && Math.round(n * 100) / 100 === n);
const document = z.object({
  Ref_Key: key, Posted: z.literal(true), DeletionMark: z.literal(false), Number: z.string(),
  Date: z.string().transform(d => d.slice(0, 10)).pipe(z.string().date()), СуммаДокумента: cents,
});
const bank = document.extend({ НазначениеПлатежа: z.string() });
const unfBank = bank.extend({ Контрагент_Key: optionalRef, ВалютаДенежныхСредств_Key: optionalRef });
const bpBank = bank.extend({
  Организация_Key: key, ВалютаДокумента_Key: key, ВидОперации: z.string(),
  Контрагент: z.string(), Контрагент_Type: z.string(), ДоговорКонтрагента_Key: optionalRef,
  ДокументОснование: z.string(), ДокументОснование_Type: z.string(),
  РасшифровкаПлатежа: z.array(z.object({ ДоговорКонтрагента_Key: optionalRef, СчетНаОплату_Key: optionalRef })),
});
const receipt = document.extend({
  Организация_Key: key, ВалютаДокумента_Key: key, Контрагент_Key: optionalRef,
  ДоговорКонтрагента_Key: optionalRef, СчетНаОплатуПоставщика_Key: optionalRef,
});

function unique(refs: (string | null)[]) {
  return [...new Set(refs.filter((r): r is string => r !== null))].sort();
}

function typedRef(value: string, type: string, wanted: string) {
  return type.replace(/^StandardODATA\./, '') === wanted ? optionalRef.parse(value) : null;
}

function common(reader: OnecReader, row: z.infer<typeof bank>, direction: ControlPayment['direction']) {
  if (row.СуммаДокумента < 0) throw new Error('Invalid 1C payment');
  return {
    fingerprint: hash(reader.source, direction, row), direction, date: row.Date, amount: row.СуммаДокумента,
    document: row.Number.trim(), purpose: row.НазначениеПлатежа.trim(), party: '',
  };
}

async function accountingRows(reader: OnecReader, month: string, direction: ControlPayment['direction']): Promise<ControlPayment[]> {
  const rub = process.env.ONEC_ACCOUNTING_RUB_REF?.trim().toLowerCase();
  const rows = await reader.financeDocuments(direction === 'income' ? 'bpIncome' : 'bpOutcome', month);
  return rows.map(raw => {
    const row = bpBank.parse(raw);
    const lines = row.РасшифровкаПлатежа;
    const base = (type: string) => typedRef(row.ДокументОснование, row.ДокументОснование_Type, type);
    const invoice = base('Document_СчетНаОплатуПоставщика');
    const allocations = lines.map(l => ({
      invoice: l.СчетНаОплату_Key ?? (lines.length === 1 ? invoice : null),
      agreement: l.ДоговорКонтрагента_Key ?? row.ДоговорКонтрагента_Key,
    }));
    if (!allocations.length || (invoice && !allocations.some(a => a.invoice === invoice))) {
      allocations.push({ invoice, agreement: row.ДоговорКонтрагента_Key });
    }
    return {
      ...common(reader, row, direction), source: 'accounting', operation: row.ВидОперации, org: row.Организация_Key,
      currencyRef: row.ВалютаДокумента_Key, currency: row.ВалютаДокумента_Key === rub ? 'RUB' : '',
      partyRef: typedRef(row.Контрагент, row.Контрагент_Type, 'Catalog_Контрагенты'),
      basis: base('Document_ПоступлениеТоваровУслуг'),
      contracts: unique([row.ДоговорКонтрагента_Key, ...lines.map(l => l.ДоговорКонтрагента_Key)]),
      allocations,
    };
  });
}

async function unfRows(reader: OnecReader, month: string): Promise<ControlPayment[]> {
  const rows: ControlPayment[] = [];
  const iso = currencyIsoByRef(await reader.currencies());
  for (const direction of ['income', 'outcome'] as const) {
    const payments = await reader.financeDocuments(direction === 'income' ? 'unfIncome' : 'unfOutcome', month);
    for (const raw of payments) {
      const row = unfBank.parse(raw);
      const currencyRef = row.ВалютаДенежныхСредств_Key ?? '';
      rows.push({
        ...common(reader, row, direction), source: 'unf', partyRef: row.Контрагент_Key, currencyRef,
        currency: iso.get(currencyRef) ?? '', operation: '', org: '', contracts: [], allocations: [], basis: null,
      });
    }
  }
  return rows;
}

async function receiptRows(reader: OnecReader, month: string): Promise<ControlReceipt[]> {
  const rows = await reader.financeDocuments('receipts', month);
  return rows.map(raw => {
    const row = receipt.parse(raw);
    return {
      ref: row.Ref_Key, org: row.Организация_Key, party: row.Контрагент_Key, currency: row.ВалютаДокумента_Key,
      agreement: row.ДоговорКонтрагента_Key, invoice: row.СчетНаОплатуПоставщика_Key, amount: row.СуммаДокумента,
    };
  });
}

async function namesFor(reader: OnecReader, payments: ControlPayment[]) {
  const refs = unique(payments.map(p => p.partyRef));
  if (!refs.length) return true;
  try {
    const names = new Map((await reader.partyTitles('Catalog_Контрагенты', refs)).map(p => [p.ref, p.title]));
    for (const row of payments) if (row.partyRef) row.party = names.get(row.partyRef) ?? '';
    return refs.every(r => !!names.get(r));
  } catch { return false; }
}

function priorMonth(month: string, count: number) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() - count);
  return date.toISOString().slice(0, 7);
}

/** Каждое чтение за месяц ограничено клиентом 1С и проверяется по количеству
 * документов. Неудачный дополнительный запрос отключает только его проверку.
 * Без полной выписки Бухгалтерии сам отчёт недостоверен. */
export async function controlReport(accounting: OnecReader, unf: OnecReader | null, month: string, today: string) {
  const warnings: string[] = [];
  const findings: ControlFinding[] = [];
  const months = [3, 2, 1, 0].map(offset => priorMonth(month, offset));
  const [income, outcome] = await Promise.all([
    accountingRows(accounting, month, 'income'), accountingRows(accounting, month, 'outcome'),
  ]);
  const bank = [...income, ...outcome];
  // Ограничиваем число одновременных запросов к Fresh. Месяцы каждого
  // источника читаются последовательно внутри независимых проверок.
  async function history() {
    const rows: ControlPayment[] = [];
    for (const m of months.slice(0, -1)) rows.push(...await accountingRows(accounting, m, 'outcome'));
    return rows;
  }
  async function closing() {
    const rows: ControlReceipt[] = [];
    for (const m of months.slice(-2)) rows.push(...await receiptRows(accounting, m));
    return rows;
  }
  const [comparison, past, receipts] = await Promise.all([
    unf ? unfRows(unf, month).catch(() => null) : null, history().catch(() => null), closing().catch(() => null),
  ]);
  if (!comparison) warnings.push('Выписка или валюты УНФ недоступны. Сверка между базами не выполнена.');
  if (!past) warnings.push('Не удалось получить все три предыдущих месяца. Регулярные расходы не проверены.');
  if (!receipts) warnings.push('Не удалось получить все поступления товаров и услуг. Закрывающие документы не проверены.');
  const accountingData = [...bank, ...(past ?? [])];
  const [bpNames, unfNames] = await Promise.all([
    namesFor(accounting, accountingData), unf && comparison ? namesFor(unf, comparison) : true,
  ]);
  if (!bpNames || !unfNames) warnings.push('Часть названий контрагентов недоступна. Платежи без названия требуют ручной сверки.');
  if (accountingData.some(p => !p.currency) || comparison?.some(p => !p.currency)) {
    warnings.push('Код валюты некоторых операций неизвестен. Между базами они не сопоставляются.');
  }
  const result = comparison ? reconcile(month, bank, comparison, findings)
    : { matched: null, exactPayments: null, accountingOnly: null, unfOnly: null };
  checkDocuments(month, bank, receipts, findings);
  const recurring = past ? checkRecurring(months, accountingData, today, findings) : [];
  findings.sort((a, b) => a.severity.localeCompare(b.severity) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  return {
    month, asOf: new Date().toISOString(), warnings,
    summary: { accounting: bank.length, unf: comparison?.length ?? null, ...result }, findings, recurring,
  };
}
