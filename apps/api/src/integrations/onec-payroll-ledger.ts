import { z } from 'zod';
import { cents, checked } from '../finance/payroll-detail.js';

export interface PayrollPosting {
  recorder: string; line: number; date: string; organization: string; person: string; amount: number;
}
export interface PayrollBalance {
  person: string; organization: string; opening: number; credit: number; debit: number; closing: number;
}
export interface PayrollLedger {
  postings: PayrollPosting[] | null;
  balances: PayrollBalance[] | null;
  names: Map<string, string>;
}

type Read = (path: string, query: Record<string, string>, label: string) => Promise<string>;
const ledger = encodeURIComponent('AccountingRegister_Хозрасчетный') + '/';
const chart = encodeURIComponent('ChartOfAccounts_Хозрасчетный');
const people = encodeURIComponent('Catalog_ФизическиеЛица');
const personType = z.literal('StandardODATA.Catalog_ФизическиеЛица');
const id = z.string().uuid().transform(s => s.toLowerCase()).refine(s => s !== '00000000-0000-0000-0000-000000000000');
const date = z.string().date();
const page = z.object({
  value: z.array(z.unknown()), 'odata.nextLink': z.never().optional(), '@odata.nextLink': z.never().optional(),
});
const account = z.object({ Ref_Key: id, Code: z.enum(['51', '70']), DeletionMark: z.literal(false) });
const person = z.object({ Ref_Key: id, Description: z.string().trim().min(1) });
const amount = z.number().finite().refine(n => Number.isSafeInteger(Math.round(n * 100)) && Math.round(n * 100) / 100 === n).transform(cents);
const posting = z.object({
  Period: z.string().datetime({ local: true }), Recorder: id,
  Recorder_Type: z.literal('StandardODATA.Document_СписаниеСРасчетногоСчета'),
  LineNumber: z.union([z.string().regex(/^\d+$/), z.number()]).pipe(z.coerce.number().int().safe().positive()),
  Active: z.literal(true), AccountDr_Key: id, AccountCr_Key: id, ExtDimensionDr1: id, ExtDimensionDr1_Type: personType,
  Организация_Key: id, Сумма: amount.refine(n => n > 0),
});
const base = z.object({ Account_Key: id, ExtDimension1: id, ExtDimension1_Type: personType, Организация_Key: id });
const balance = base.extend({ СуммаBalanceDr: amount, СуммаBalanceCr: amount });
const turnovers = base.extend({
  СуммаOpeningBalanceDr: amount, СуммаOpeningBalanceCr: amount, СуммаTurnoverDr: amount, СуммаTurnoverCr: amount,
  СуммаClosingBalanceDr: amount, СуммаClosingBalanceCr: amount,
});

const guid = (key: string) => "guid'" + key + "'";
const midnight = (s: string) => "datetime'" + s + "T00:00:00'";

// Запрашиваем лишнюю строку для контроля предела. Усечённый ответ и ссылки
// на продолжение отклоняем, чтобы не показать частичное сальдо как полное.
async function table<T extends z.AnyZodObject>(read: Read, path: string, schema: T, filter: string, limit: number,
  fields = Object.keys(schema.shape).join(',')): Promise<Array<z.output<T>>> {
  const raw = await read(path, {
    '$format': 'json', '$filter': filter, '$select': fields, '$top': String(limit + 1),
  }, 'payroll-ledger');
  const rows = page.parse(JSON.parse(raw)).value;
  if (rows.length > limit) throw new Error('1C payroll ledger limit exceeded');
  return z.array(schema).parse(rows);
}

async function readNames(read: Read, refs: string[]) {
  const names = new Map<string, string>();
  if (refs.length > 2000) throw new Error('1C payroll directory limit exceeded');
  for (let i = 0; i < refs.length; i += 20) {
    const batch = refs.slice(i, i + 20);
    const filter = batch.map(key => 'Ref_Key eq ' + guid(key)).join(' or ');
    for (const row of await table(read, people, person, filter, batch.length)) {
      if (!batch.includes(row.Ref_Key) || names.has(row.Ref_Key)) throw new Error('Invalid 1C payroll person');
      names.set(row.Ref_Key, row.Description);
    }
  }
  return names;
}

function signed(credit: number, debit: number) {
  if (credit < 0 || debit < 0 || (credit && debit)) throw new Error('Ambiguous 1C payroll balance');
  return checked(credit - debit);
}

async function readBalances(read: Read, interval: string, start: string, after: string, salary: string) {
  const filter = 'Account_Key eq ' + guid(salary);
  async function snapshot(day: string) {
    const path = ledger + 'Balance(Period=' + midnight(day) + ')';
    const result = new Map<string, number>();
    for (const row of await table(read, path, balance, filter, 10000)) {
      const key = row.Организация_Key + ':' + row.ExtDimension1;
      if (row.Account_Key !== salary || result.has(key)) throw new Error('Invalid 1C payroll balance');
      result.set(key, signed(row.СуммаBalanceCr, row.СуммаBalanceDr));
    }
    return result;
  }
  const lines = await table(read, ledger + 'BalanceAndTurnovers(' + interval + ')', turnovers, filter, 10000);
  const [opening, closing] = await Promise.all([snapshot(start), snapshot(after)]);
  const seen = new Set<string>();
  const result: PayrollBalance[] = [];
  for (const row of lines) {
    const key = row.Организация_Key + ':' + row.ExtDimension1;
    const first = signed(row.СуммаOpeningBalanceCr, row.СуммаOpeningBalanceDr);
    const last = signed(row.СуммаClosingBalanceCr, row.СуммаClosingBalanceDr);
    const credit = row.СуммаTurnoverCr, debit = row.СуммаTurnoverDr;
    if (row.Account_Key !== salary || seen.has(key) || checked(checked(first + credit) - debit) !== last
        || (opening.get(key) ?? 0) !== first || (closing.get(key) ?? 0) !== last) throw new Error('Inconsistent 1C payroll balance');
    opening.delete(key);
    closing.delete(key);
    seen.add(key);
    result.push({ organization: row.Организация_Key, person: row.ExtDimension1, opening: first, closing: last, credit, debit });
  }
  if (opening.size || closing.size) throw new Error('Incomplete 1C payroll balances');
  return result;
}

async function readPostings(read: Read, interval: string, start: string, through: string, salary: string, bank: string) {
  const filter = 'AccountDr_Key eq ' + guid(salary) + ' and AccountCr_Key eq ' + guid(bank) + ' and Active eq true';
  const recorder = z.object({ Recorder: id, Recorder_Type: z.string().regex(/^StandardODATA\.Document_.+$/) }).passthrough();
  const lines = await table(read, ledger + 'RecordsWithExtDimensions(' + interval + ')', recorder, filter, 30000,
    Object.keys(posting.shape).join(','));
  const rejected = new Set<string>();
  const rows: PayrollPosting[] = [];
  for (const raw of lines) {
    if (raw.Recorder_Type !== 'StandardODATA.Document_СписаниеСРасчетногоСчета') continue;
    const parsed = posting.safeParse(raw);
    if (!parsed.success || parsed.data.Period.slice(0, 10) < start || parsed.data.Period.slice(0, 10) > through
        || parsed.data.AccountDr_Key !== salary || parsed.data.AccountCr_Key !== bank) {
      rejected.add(raw.Recorder);
      continue;
    }
    const row = parsed.data;
    rows.push({
      recorder: row.Recorder, line: row.LineNumber, date: row.Period.slice(0, 10), organization: row.Организация_Key,
      person: row.ExtDimensionDr1, amount: row.Сумма,
    });
  }
  // Даже если оставшиеся строки случайно дают сумму платежа, повреждённое списание не распределяем.
  return rows.filter(row => !rejected.has(row.recorder));
}

// В 1С границы оборотов включают последнюю секунду периода, остаток берём на начало следующего дня.
export async function readPayrollLedger(baseUrl: URL, start: string, through: string, read: Read): Promise<PayrollLedger> {
  if (!baseUrl.pathname.startsWith('/a/ea/') || !date.safeParse(start).success || !date.safeParse(through).success
    || start > through || start < '2000-01-01' || through > '2100-12-31'
    || Date.parse(through) - Date.parse(start) > 3653 * 86400000) throw new Error('Invalid 1C payroll ledger period');
  const accounts = await table(read, chart, account, "DeletionMark eq false and (Code eq '70' or Code eq '51')", 2);
  const salary = accounts.find(row => row.Code === '70')?.Ref_Key;
  const bank = accounts.find(row => row.Code === '51')?.Ref_Key;
  if (!salary || !bank || salary === bank) throw new Error('Invalid 1C payroll accounts');
  const after = new Date(Date.parse(through) + 86400000).toISOString().slice(0, 10);
  const interval = 'StartPeriod=' + midnight(start) + ",EndPeriod=datetime'" + through + "T23:59:59'";
  // Независимые проверки. При сбое одной в отчёте остаётся вторая с отдельным предупреждением.
  const [postings, balances] = await Promise.all([
    readPostings(read, interval, start, through, salary, bank).catch(() => null),
    readBalances(read, interval, start, after, salary).catch(() => null),
  ]);
  const refs = [...new Set([...(postings ?? []), ...(balances ?? [])].map(r => r.person))];
  const names = await readNames(read, refs).catch(() => new Map<string, string>());
  return { postings, balances, names };
}
