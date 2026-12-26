import { describe, expect, it } from 'vitest';
import { OnecReader } from './onec.js';

const key = (n: number) => 'aaabbccc-0000-4000-8000-' + String(n).padStart(12, '0');
const organization = key(1), employee = key(2), doc = key(3), salary = key(70), bank = key(51);
const start = '2024-02-01', through = '2024-02-29';
const personType = 'StandardODATA.Catalog_ФизическиеЛица';
const base = { Account_Key: salary, Организация_Key: organization, ExtDimension1: employee, ExtDimension1_Type: personType };
const line = {
  Period: '2024-02-29T23:59:59', Recorder: doc, Recorder_Type: 'StandardODATA.Document_СписаниеСРасчетногоСчета',
  LineNumber: '1', Active: true, AccountDr_Key: salary, AccountCr_Key: bank, Организация_Key: organization,
  ExtDimensionDr1: employee, ExtDimensionDr1_Type: personType, Сумма: 23.45,
};
const movement = { ...base, СуммаOpeningBalanceDr: 0, СуммаOpeningBalanceCr: 30,
  СуммаTurnoverCr: 2.45, СуммаTurnoverDr: 23.45, СуммаClosingBalanceDr: 0, СуммаClosingBalanceCr: 9 };
const chart = [{ Code: '51', Ref_Key: bank, DeletionMark: false }, { Code: '70', Ref_Key: salary, DeletionMark: false }];
function fixture(overrides: Record<string, unknown> = {}, app = 'ea') {
  const calls: URL[] = [];
  const baseUrl = 'https://1cfresh.com/a/' + app + '/123/odata/standard.odata/';
  const output: Record<string, unknown> = {
    accounts: { value: chart }, records: { value: [line] }, movement: { value: [movement] },
    first: { value: [{ ...base, СуммаBalanceCr: 30, СуммаBalanceDr: 0 }] },
    last: { value: [{ ...base, СуммаBalanceCr: 9, СуммаBalanceDr: 0 }] },
    names: { value: [{ Ref_Key: employee, Description: 'Пример' }] }, ...overrides,
  };
  const reader = new OnecReader({ baseUrl, username: 'test', password: 'test' }, async (input, init) => {
    const url = new URL(String(input));
    if (init?.method !== 'GET' || !url.href.startsWith(baseUrl) || init.redirect !== 'error') throw new Error();
    calls.push(url);
    const path = decodeURIComponent(url.pathname);
    const kind = path.endsWith('ChartOfAccounts_Хозрасчетный') ? 'accounts' : path.includes('RecordsWithExtDimensions(') ? 'records'
      : path.includes('BalanceAndTurnovers(') ? 'movement' : path.endsWith('Catalog_ФизическиеЛица') ? 'names'
        : path.includes('Balance(') ? path.includes(start) ? 'first' : 'last' : 'invalid';
    return output[kind] ? Response.json(output[kind]) : new Response('', { status: 401 });
  });
  return { reader, calls };
}

describe('Счёт 70 Бухгалтерии', () => {
  it('выбирает только активные 70/51, проверяет остаток с обеих сторон интервала и нормализует копейки', async () => {
    const { reader, calls } = fixture();
    const data = await reader.payrollLedger(start, through);
    expect(data.balances).toEqual([{ organization, person: employee, opening: 3000, closing: 900, debit: 2345, credit: 245 }]);
    expect(data.postings).toEqual([{ organization, person: employee, date: through, amount: 2345, line: 1, recorder: doc }]);
    expect(data.names.get(employee)).toBe('Пример');
    const record = calls.find(u => u.pathname.includes('RecordsWithExtDimensions'))!;
    expect(record.searchParams.get('$filter')).toBe("AccountDr_Key eq guid'" + salary + "' and AccountCr_Key eq guid'" + bank + "' and Active eq true");
    expect(decodeURIComponent(record.pathname)).toContain("EndPeriod=datetime'2024-02-29T23:59:59'");
    expect(calls.some(u => decodeURIComponent(u.pathname).includes("Balance(Period=datetime'2024-03-01T00:00:00')"))).toBe(true);
    expect(calls.map(u => u.searchParams.get('$select')).join()).not.toMatch(/Содержание|Телефон|Карт|СНИЛС|Назначение/);
    expect(calls).toHaveLength(6);
  });
  it('не обращается в УНФ и отвергает некорректный диапазон до запроса', async () => {
    const bp = fixture(), unf = fixture({}, 'sbm');
    await expect(unf.reader.payrollLedger(start, through)).rejects.toThrow();
    for (const date of ['2024-02-30', '2024-01-31', '2035-01-01', "2024-02-01')"]) {
      await expect(bp.reader.payrollLedger(start, date)).rejects.toThrow();
    }
    expect([...bp.calls, ...unf.calls]).toHaveLength(0);
    await expect(fixture({ accounts: { value: [chart[0]] } }).reader.payrollLedger(start, through)).rejects.toThrow();
  });
  it('скрывает неполный или несогласованный остаток, сохраняя проверяемые выплаты', async () => {
    for (const bad of [{ first: { value: [] } }, { last: null }, { movement: { value: [movement, movement] } },
      { movement: { value: [{ ...movement, СуммаTurnoverDr: 20 }] } }, { last: { value: [], 'odata.nextLink': 'unexpected' } },
      { last: { value: [{ ...base, СуммаBalanceCr: 9, СуммаBalanceDr: 0, Организация_Key: key(6) }] } }]) {
      const result = await fixture(bad).reader.payrollLedger(start, through);
      expect(result.balances).toBeNull();
      expect(result.postings).toHaveLength(1);
    }
  });
  it('изолирует сторно по документу и не учитывает ручную операцию в платежах', async () => {
    const records = { value: [line, { ...line, Recorder: key(6) }, { ...line, Recorder: key(6), LineNumber: '2', Сумма: -1 },
      { ...line, Recorder: key(8), Recorder_Type: 'StandardODATA.Document_ОперацияБух' }] };
    const result = await fixture({ records }).reader.payrollLedger(start, through);
    expect(result.postings?.map(p => p.recorder)).toEqual([doc]);
  });
  it('не следует ссылкам продолжения и не связывает чужие или ошибочные проводки с зарплатой', async () => {
    const invalid = [{ AccountDr_Key: bank }, { AccountCr_Key: salary }, { Active: false }, { ExtDimensionDr1_Type: 'unexpected' },
      { Period: '2024-03-01T00:00:00' }, { Сумма: 0.123 }, { Сумма: -23.45 }];
    for (const change of invalid) {
      const result = await fixture({ records: { value: [{ ...line, ...change }] } }).reader.payrollLedger(start, through);
      expect(result.postings).toEqual([]);
    }
    for (const records of [{ value: [line], '@odata.nextLink': 'unexpected' }, { value: [{ ...line, Recorder_Type: 'other' }] }]) {
      const result = await fixture({ records, names: { value: [{ Ref_Key: key(7), Description: 'Другой' }] } }).reader.payrollLedger(start, through);
      expect(result.postings).toBeNull();
      expect(result.balances).toHaveLength(1);
      expect(result.names.size).toBe(0);
    }
  });
});
