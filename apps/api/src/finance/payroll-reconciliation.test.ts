import { describe, expect, it, vi } from 'vitest';
import { OnecReader } from '../integrations/onec.js';
import { accountingPayrollReport } from './accounting-payroll.js';
import { confirmedCards, netByPerson, reconcilePayroll, throughDay } from './payroll-reconciliation.js';

const key = (n: number) => 'aaabbccc-0000-4000-8000-' + String(n).padStart(12, '0');
const organization = key(1), person = key(2), other = key(3), recorder = key(4), currency = key(5);
const through = '2026-01-08', month = '2026-01';
const doc = { Ref_Key: recorder, Posted: true, DeletionMark: false, Date: through + 'T09:00:00',
  Организация_Key: organization, ВидОперации: 'ПеречислениеЗП', СуммаДокумента: 100.12, ВалютаДокумента_Key: currency,
  ПеречислениеЗаработнойПлаты: [{ LineNumber: '1', СуммаПлатежа: 100.12, Ведомость: key(6),
    Ведомость_Type: 'StandardODATA.Document_ВедомостьНаВыплатуЗарплатыВБанк' }] };
const ledger = {
  names: new Map([[person, 'А'], [other, 'Б']]),
  postings: [{ organization, person, amount: 9012, line: 1, date: through, recorder },
    { organization, person: other, amount: 1000, line: 2, date: through, recorder }],
  balances: [{ organization, person, opening: 10000, credit: 1000, debit: 9012, closing: 1988 },
    { organization, person: other, opening: 0, credit: 0, debit: 1000, closing: -1000 }],
};
const ctx = { source: 'source', through, ledger, docs: [doc], bankTotal: 10012,
  organizations: new Set([organization]), net: new Map([[person, 1000]]) };

describe('Сверка зарплаты и фактических перечислений', () => {
  it('показывает сальдо отдельно от текущего расчёта и выплат без взаимозачёта между людьми', () => {
    const result = reconcilePayroll(ctx, []);
    expect(result).toMatchObject({
      matchedDocuments: 1, statements: 1, matched: 100.12, bankTotal: 100.12, unallocated: 0,
      employeeOwes: 10, employerOwes: 19.88, rows: [
        { employee: 'А', net: 10, paid: 90.12, closing: 19.88, opening: 100, direct: 0, byStatement: 90.12 },
        { employee: 'Б', net: null, paid: 10, closing: -10, payments: [{ date: through, amount: 10, kind: 'statement' }] },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/aaabbccc|source|Ключ|Ведомость/);
  });
  it('при разных получателях в банке и в проводке исключает только спорную выплату из обеих таблиц', () => {
    const direct = { ...doc, ВидОперации: 'ПеречислениеЗаработнойПлатыРаботнику',
      Контрагент_Type: 'StandardODATA.Catalog_ФизическиеЛица', Контрагент: person };
    const postings = [ledger.postings[0]!, { ...ledger.postings[1]!, recorder: key(19) }];
    const result = reconcilePayroll({ ...ctx, ledger: { ...ledger, postings },
      docs: [{ ...direct, СуммаДокумента: 90.12 }, { ...direct, СуммаДокумента: 10, Ref_Key: key(19) }] }, [])!;
    expect(result).toMatchObject({ matchedDocuments: 1, unallocated: 10, direct: 90.12 });
    expect(confirmedCards(ctx.source, new Map([[key(9), 10012]]), new Map([[key(9), person]]), result))
      .toEqual(new Map([[key(9), 9012]]));
  });
  it('не делит выплату между карточками одного физлица и скрывает неполный расчёт', () => {
    const links = new Map([[key(9), person], [key(10), person]]);
    const net = new Map<string, number | null>([[key(9), 920], [key(10), 80]]);
    expect(netByPerson(net, links)).toEqual(new Map([[person, 1000]]));
    net.set(key(10), null);
    expect(netByPerson(net, links).get(person)).toBeNull();
    links.delete(key(10));
    expect(netByPerson(net, links).size).toBe(0);
  });
  it('отделяет сбой получения платежей от сбоя остатков и исключает чужую организацию', () => {
    const warnings: string[] = [];
    expect(reconcilePayroll({ ...ctx, ledger: { ...ledger, postings: null } }, warnings))
      .toMatchObject({ matched: null, unallocated: null, employerOwes: 19.88, rows: [{ paid: null }, { paid: null }] });
    for (const balances of [null, [], ledger.balances.slice(0, 1)]) {
      expect(reconcilePayroll({ ...ctx, ledger: { ...ledger, balances } }, warnings))
        .toMatchObject({ employerOwes: null, employeeOwes: null, matched: 100.12 });
    }
    expect(reconcilePayroll({ ...ctx, organizations: new Set([key(7)]) }, warnings)).toBeNull();
    expect(reconcilePayroll({ ...ctx, ledger: { ...ledger, postings: [] } }, warnings))
      .toMatchObject({ unallocated: 100.12, matchedDocuments: 0, rows: [{ paid: null }, { paid: null }] });
    const rejected = reconcilePayroll({ ...ctx, ledger: { ...ledger, postings: [], balances: null } }, warnings)!;
    expect(rejected).toMatchObject({ matched: 0, unallocated: 100.12, employerOwes: null });
    expect(confirmedCards(ctx.source, new Map([[key(9), 10012]]), new Map([[key(9), person]]), rejected).size).toBe(0);
    expect(warnings.join()).not.toContain('aaabbccc');
  });
  it('сверяет банк по дню организации в незакрытом месяце и исключает будущие списания', async () => {
    expect(throughDay('2024-02', through)).toBe('2024-02-29');
    const reader = new OnecReader({ baseUrl: 'https://1cfresh.com/a/ea/123/odata/standard.odata/', username: 'test',
      password: 'test' }, async () => { throw new Error('No external requests'); });
    vi.spyOn(reader, 'financeDocuments').mockImplementation(async kind => kind === 'salaryPayments'
      ? [doc, { ...doc, Ref_Key: key(15), Date: '2026-01-09T00:00:00' }] : []);
    const load = vi.spyOn(reader, 'payrollLedger').mockResolvedValue(ledger);
    vi.stubEnv('ONEC_ACCOUNTING_RUB_REF', currency);
    try {
      const result = await accountingPayrollReport(reader, month, new Map(), month, through);
      expect(load).toHaveBeenCalledWith('2026-01-01', through);
      expect(result).toMatchObject({ bankPaid: 100.12, totals: { accrued: null },
        reconciliation: { through, documents: 1, matched: 100.12, employerOwes: 19.88 } });
      load.mockRejectedValueOnce(new Error('private data'));
      const partial = await accountingPayrollReport(reader, month, new Map(), month, through);
      expect(partial).toMatchObject({ bankPaid: 100.12, reconciliation: null });
      expect(JSON.stringify(partial)).not.toContain('private data');
    } finally { vi.unstubAllEnvs(); }
  });
});
