import { describe, expect, it, vi } from 'vitest';
import { OnecReader, type OnecParty } from './onec.js';

const party = (overrides: Partial<OnecParty> = {}): OnecParty => ({
  Ref_Key: 'aaaaaaaa-0000-4000-8000-000000000001', DataVersion: 'AAAA',
  DeletionMark: false, IsFolder: false, Description: 'Организация', НаименованиеПолное: 'ООО Организация',
  ИНН: '7707083893', КПП: '773601001', РегистрационныйНомер: '1027700132195',
  Недействителен: false, ЮридическоеФизическоеЛицо: '', ...overrides,
});
const config = { baseUrl: 'https://1cfresh.com/a/sbm/123/odata/standard.odata', username: 'test', password: 'secret' };
function mockedReader(responses: Array<string | object | Response>) {
  const fetcher = vi.fn(async () => {
    const next = responses.shift();
    if (next === undefined) throw new Error('Unexpected request');
    return next instanceof Response ? next : new Response(typeof next === 'string' ? next : JSON.stringify(next));
  });
  return { reader: new OnecReader(config, fetcher as typeof fetch), fetcher };
}
describe('1C read-only client completeness and credentials', () => {
  it('reads through short server pages and never follows an external nextLink', async () => {
    const second = party({ Ref_Key: 'aaaaaaaa-0000-4000-8000-000000000002' });
    const { reader, fetcher } = mockedReader(['2', { value: [party()], 'odata.nextLink': 'https://evil.example/' }, { value: [second] }, '2']);
    expect(await reader.counterparties()).toHaveLength(2);
    const calls = fetcher.mock.calls as unknown as Array<[URL, RequestInit]>;
    expect(calls.every(([url, opts]) => url.hostname === '1cfresh.com' && opts.method === 'GET' && opts.redirect === 'error')).toBe(true);
    expect(new Headers(calls[0]![1].headers).get('Accept')).toBe('application/json');
    expect(calls[0]![0].href).toContain('DeletionMark%20eq%20false%20and%20IsFolder%20eq%20false');
    expect(calls.every(([url]) => !url.href.includes('+'))).toBe(true);
    expect(calls[2]![0].searchParams.get('$skip')).toBe('1');
  });
  it('fails on duplicate, incomplete or count-changing pages', async () => {
    for (const responses of [
      ['2', { value: [party()] }, { value: [party()] }],
      ['2', { value: [] }], ['1', { value: [party()] }, '2'],
      ['1', { value: [{ Ref_Key: 'malformed' }] }],
    ]) await expect(mockedReader(responses).reader.counterparties()).rejects.toThrow();
  });
  it('fails instead of treating unauthorized or malformed count as empty data', async () => {
    await expect(mockedReader([new Response('private response', { status: 401 })]).reader.counterparties()).rejects.toThrow('HTTP 401');
    await expect(mockedReader(['<html>login</html>']).reader.counterparties()).rejects.toThrow('Invalid 1C count');
  });
  it('rejects credential forwarding to arbitrary hosts or non-HTTPS URLs', () => {
    for (const baseUrl of ['http://1cfresh.com/a/sbm/123/odata/standard.odata', 'https://evil.example/a/sbm/123/odata/standard.odata', config.baseUrl + '?password=bad']) {
      expect(() => new OnecReader({ ...config, baseUrl })).toThrow();
    }
  });
});

describe('1C published sets and field samples', () => {
  it('lists only well-formed entity set names from the service document', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { name: 'Catalog_Банки', url: 'Catalog_Банки' }, { url: 'AccumulationRegister_ДоходыИРасходы' },
      { name: '../../etc' }, { name: 'Catalog_Плохое имя' }, { name: 'Catalog_Банки' },
    ] }]);
    expect(await reader.publishedEntitySets()).toEqual(['AccumulationRegister_ДоходыИРасходы', 'Catalog_Банки']);
    const url = (fetcher.mock.calls[0] as unknown as [URL])[0];
    expect(url.href).toBe('https://1cfresh.com/a/sbm/123/odata/standard.odata/?%24format=json');
  });

  it('samples register turnovers for a period and returns field names, never values', async () => {
    const { reader, fetcher } = mockedReader([{ value: [{
      СчетУчета_Key: 'aaaaaaaa-0000-4000-8000-000000000001', СуммаДоходовTurnover: 1500000,
    }] }]);
    const published = new Set(['AccumulationRegister_ДоходыИРасходы']);
    const fields = await reader.sampleFields('AccumulationRegister_ДоходыИРасходы', published, {
      from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-31T23:59:59Z'),
    });
    expect(fields).toEqual(['СчетУчета_Key', 'СуммаДоходовTurnover']);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain("AccumulationRegister_ДоходыИРасходы/Turnovers(StartPeriod=datetime'2026-10-01T00:00:00',EndPeriod=datetime'2026-10-31T23:59:59')");
    expect(url).toContain('$top=1');
  });

  it('flattens tabular sections to field paths and reports an empty set as null', async () => {
    const { reader } = mockedReader([
      { value: [{ Ref_Key: 'aaaaaaaa-0000-4000-8000-000000000001', Доходы: [{ Статья_Key: 'x', Сумма: 1 }], Пусто: [] }] },
      { value: [] },
    ]);
    const published = new Set(['Document_Бюджет', 'Catalog_СтатьиДоходов']);
    const period = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-31T23:59:59Z') };
    expect(await reader.sampleFields('Document_Бюджет', published, period))
      .toEqual(['Ref_Key', 'Доходы/Статья_Key', 'Доходы/Сумма', 'Пусто[]']);
    expect(await reader.sampleFields('Catalog_СтатьиДоходов', published, period)).toBeNull();
  });

  it('refuses names that the base did not publish without sending a request', async () => {
    const { reader, fetcher } = mockedReader([]);
    const period = { from: new Date(), to: new Date() };
    await expect(reader.sampleFields('Catalog_Банки', new Set(), period)).rejects.toThrow('Unsupported 1C entity');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('1C income and expense turnovers for the BDR', () => {
  const period = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-31T23:59:59Z') };
  const A = 'AAAAAAAA-0000-4000-8000-000000000001', B = 'aaaaaaaa-0000-4000-8000-000000000002';

  it('asks 1C to group by account and rounds kopecks', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { СчетУчета_Key: A, СуммаДоходовTurnover: 100.004, СуммаРасходовTurnover: 0 },
      { СчетУчета_Key: B, СуммаРасходовTurnover: 55.5 },
    ] }]);
    expect(await reader.incomeExpenseTurnovers(period)).toEqual([
      { accountRef: A.toLowerCase(), income: 100, expense: 0 },
      { accountRef: B, income: 0, expense: 55.5 },
    ]);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain("AccumulationRegister_ДоходыИРасходы/Turnovers(StartPeriod=datetime'2026-10-01T00:00:00',EndPeriod=datetime'2026-10-31T23:59:59',Dimensions='СчетУчета')");
  });

  it('falls back to reading all dimensions and folds them when Dimensions is rejected', async () => {
    const { reader, fetcher } = mockedReader([
      new Response('bad request', { status: 400 }),
      { value: [
        { СчетУчета_Key: A, СуммаДоходовTurnover: 10, ЗаказПокупателя_Key: 'x' },
        { СчетУчета_Key: A, СуммаДоходовTurnover: 5, СуммаРасходовTurnover: 1, ЗаказПокупателя_Key: 'y' },
      ] },
    ]);
    expect(await reader.incomeExpenseTurnovers(period)).toEqual([{ accountRef: A.toLowerCase(), income: 15, expense: 1 }]);
    const second = decodeURIComponent((fetcher.mock.calls[1] as unknown as [URL])[0].href);
    expect(second).not.toContain('Dimensions');
  });

  it('does not hide other 1C failures behind the fallback', async () => {
    const { reader, fetcher } = mockedReader([new Response('', { status: 401 })]);
    await expect(reader.incomeExpenseTurnovers(period)).rejects.toThrow('HTTP 401');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads the whole management chart of accounts, keeping accounts marked for deletion', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { Ref_Key: A, Code: ' 90.1 ', Description: 'Выручка ', Parent_Key: '00000000-0000-0000-0000-000000000000', DeletionMark: false },
      { Ref_Key: B, Code: '90.1.1', Description: 'Услуги', Parent_Key: A, DeletionMark: true },
    ] }]);
    expect(await reader.managementAccounts()).toEqual([
      { ref: A.toLowerCase(), code: '90.1', title: 'Выручка', parentRef: null, deleted: false },
      { ref: B, code: '90.1.1', title: 'Услуги', parentRef: A.toLowerCase(), deleted: true },
    ]);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain('ChartOfAccounts_Управленческий?');
    expect(url).not.toContain('DeletionMark');
  });
});

describe('1C management accounting postings for the BDR', () => {
  const period = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-31T23:59:59Z') };
  const A = 'AAAAAAAA-0000-4000-8000-000000000001', B = 'aaaaaaaa-0000-4000-8000-000000000002';

  it('reads one month of register records, skips inactive ones and folds them by debit/credit pair and scenario', async () => {
    const PLAN = 'aaaaaaaa-0000-4000-8000-000000000009';
    const { reader, fetcher } = mockedReader([{ value: [
      { AccountDr_Key: A, AccountCr_Key: B, Сумма: 100.004, Active: true, СценарийПланирования_Key: '00000000-0000-0000-0000-000000000000' },
      { AccountDr_Key: A, AccountCr_Key: B, Сумма: 50 },
      { AccountDr_Key: A, AccountCr_Key: B, Сумма: 999, Active: false },
      { AccountDr_Key: A, AccountCr_Key: B, Сумма: 7, СценарийПланирования_Key: PLAN },
      { AccountDr_Key: B, AccountCr_Key: A, Сумма: 10 },
    ] }]);
    expect(await reader.managementPostings(period)).toEqual([
      { dr: A.toLowerCase(), cr: B, scenario: null, amount: 150 },
      { dr: A.toLowerCase(), cr: B, scenario: PLAN, amount: 7 },
      { dr: B, cr: A.toLowerCase(), scenario: null, amount: 10 },
    ]);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain('AccountingRegister_Управленческий_RecordType?');
    expect(url).toContain("$filter=Period ge datetime'2026-10-01T00:00:00' and Period le datetime'2026-10-31T23:59:59'");
    expect(url).toContain('$select=AccountDr_Key,AccountCr_Key,Сумма,Active,СценарийПланирования_Key');
  });

  it('reads postings without the scenario when the base does not know that field', async () => {
    const { reader, fetcher } = mockedReader([
      new Response('bad', { status: 400 }),
      { value: [{ AccountDr_Key: A, AccountCr_Key: B, Сумма: 5 }] },
    ]);
    expect(await reader.managementPostings(period)).toEqual([{ dr: A.toLowerCase(), cr: B, scenario: null, amount: 5 }]);
    expect(decodeURIComponent((fetcher.mock.calls[1] as unknown as [URL])[0].href)).toContain('$select=AccountDr_Key,AccountCr_Key,Сумма,Active&');
  });

  it('asks for the scenario field only once per reader if the base rejects it', async () => {
    const { reader, fetcher } = mockedReader([
      new Response('bad', { status: 400 }),
      { value: [{ AccountDr_Key: A, AccountCr_Key: B, Сумма: 5 }] },
      { value: [{ AccountDr_Key: A, AccountCr_Key: B, Сумма: 6 }] },
    ]);
    await reader.managementPostings(period);
    expect(await reader.managementPostings(period)).toEqual([{ dr: A.toLowerCase(), cr: B, scenario: null, amount: 6 }]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('refuses a partial answer instead of under-counting costs', async () => {
    const row = { AccountDr_Key: A, AccountCr_Key: B, Сумма: 1 };
    await expect(mockedReader([{ value: [row], 'odata.nextLink': 'https://1cfresh.com/next' }]).reader.managementPostings(period))
      .rejects.toThrow('Incomplete 1C postings page');
    await expect(mockedReader([{ value: [{ ...row, Сумма: '1' }] }]).reader.managementPostings(period))
      .rejects.toThrow('Invalid 1C posting');
  });
});

describe('1C money for the finance section', () => {
  const period = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-31T23:59:59Z') };
  const ITEM = 'AAAAAAAA-0000-4000-8000-000000000001', BANK = 'aaaaaaaa-0000-4000-8000-000000000002';
  const CASH = 'aaaaaaaa-0000-4000-8000-000000000003', PLAN = 'aaaaaaaa-0000-4000-8000-000000000004';
  const EMPTY = '00000000-0000-0000-0000-000000000000';
  const PARTY = 'aaaaaaaa-0000-4000-8000-000000000005', DOC = 'aaaaaaaa-0000-4000-8000-000000000006';
  const bank = { БанковскийСчетКасса: BANK, БанковскийСчетКасса_Type: 'StandardODATA.Catalog_БанковскиеСчета' };
  const cash = { БанковскийСчетКасса: CASH, БанковскийСчетКасса_Type: 'StandardODATA.Catalog_Кассы' };

  it('reads money movements by item, account, counterparty and scenario, folding kopecks', async () => {
    const party = { Аналитика: PARTY, Аналитика_Type: 'StandardODATA.Catalog_Контрагенты' };
    const { reader, fetcher } = mockedReader([{ value: [
      { Статья_Key: ITEM, ...bank, ...party, СценарийПланирования_Key: EMPTY, СуммаПриходTurnover: 100.004, СуммаРасходTurnover: 0 },
      { Статья_Key: ITEM, ...bank, ...party, СценарийПланирования_Key: EMPTY, СуммаРасходTurnover: 30 },
      { Статья_Key: EMPTY, ...cash, Аналитика: PARTY, Аналитика_Type: 'StandardODATA.Catalog_Прочее', СценарийПланирования_Key: PLAN, СуммаРасходTurnover: 5 },
    ] }]);
    expect(await reader.moneyMovements(period)).toEqual([
      { itemRef: ITEM.toLowerCase(), place: { ref: BANK, kind: 'bank' }, party: { ref: PARTY, catalog: 'Catalog_Контрагенты' }, scenarioRef: null, income: 100, outcome: 30 },
      { itemRef: null, place: { ref: CASH, kind: 'cash' }, party: { ref: PARTY, catalog: null }, scenarioRef: PLAN, income: 0, outcome: 5 },
    ]);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain("AccumulationRegister_ДвиженияДенежныхСредств/Turnovers(StartPeriod=datetime'2026-10-01T00:00:00',"
      + "EndPeriod=datetime'2026-10-31T23:59:59',Dimensions='Статья,БанковскийСчетКасса,Аналитика,СценарийПланирования')");
  });

  it('reads payments of a period with date and document, skipping inactive records', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { Period: '2026-10-05T10:00:00', Recorder: DOC, Recorder_Type: 'StandardODATA.Document_РасходСоСчета', Active: true,
        Статья_Key: ITEM, ...bank, Аналитика: PARTY, Аналитика_Type: 'StandardODATA.Catalog_Сотрудники', СуммаРасход: 1500.004 },
      { Period: '2026-10-06T10:00:00', Recorder: DOC, Recorder_Type: 'StandardODATA.Document_РасходСоСчета', Active: false, СуммаРасход: 9 },
    ] }]);
    expect(await reader.moneyRecords(period)).toEqual([{
      date: '2026-10-05T10:00:00', document: { ref: DOC, type: 'Document_РасходСоСчета' },
      itemRef: ITEM.toLowerCase(), place: { ref: BANK, kind: 'bank' }, party: { ref: PARTY, catalog: 'Catalog_Сотрудники' },
      scenarioRef: null, income: 0, outcome: 1500,
    }]);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain('AccumulationRegister_ДвиженияДенежныхСредств_RecordType?');
    expect(url).toContain("$filter=Period ge datetime'2026-10-01T00:00:00' and Period le datetime'2026-10-31T23:59:59'");
    await expect(mockedReader([{ value: [], 'odata.nextLink': 'https://1cfresh.com/next' }]).reader.moneyRecords(period))
      .rejects.toThrow('1C money records safety limit exceeded');
  });

  it('reads party titles by reference in chunks and only from known catalogs', async () => {
    const refs = Array.from({ length: 41 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(100 + i).padStart(12, '0')}`);
    const { reader, fetcher } = mockedReader([
      { value: [{ Ref_Key: refs[0], Description: 'ООО Ромашка' }] },
      { value: [{ Ref_Key: refs[40], Description: 'ИП Иванов' }] },
    ]);
    expect((await reader.partyTitles('Catalog_Контрагенты', [...refs, EMPTY])).map((c) => c.title)).toEqual(['ООО Ромашка', 'ИП Иванов']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain('Catalog_Контрагенты?');
    expect(url).toContain('$select=Ref_Key,Description');
    await expect(reader.partyTitles('Catalog_Чужой' as never, refs)).rejects.toThrow('Unsupported 1C entity');
  });

  it('falls back to all dimensions when 1C rejects Dimensions, and refuses partial or malformed answers', async () => {
    const row = { Статья_Key: ITEM, ...bank, СуммаПриходTurnover: 1, Проект_Key: 'x' };
    const fallback = mockedReader([new Response('bad', { status: 400 }), { value: [row, { ...row, Проект_Key: 'y' }] }]);
    expect(await fallback.reader.moneyMovements(period)).toEqual([
      { itemRef: ITEM.toLowerCase(), place: { ref: BANK, kind: 'bank' }, party: { ref: null, catalog: null }, scenarioRef: null, income: 2, outcome: 0 },
    ]);
    expect(decodeURIComponent((fallback.fetcher.mock.calls[1] as unknown as [URL])[0].href)).not.toContain('Dimensions');
    await expect(mockedReader([{ value: [row], 'odata.nextLink': 'https://1cfresh.com/next' }]).reader.moneyMovements(period))
      .rejects.toThrow('Incomplete 1C page');
    await expect(mockedReader([{ value: [{ ...row, СуммаПриходTurnover: '1' }] }]).reader.moneyMovements(period))
      .rejects.toThrow('Invalid 1C money movement');
    await expect(mockedReader([new Response('', { status: 401 })]).reader.moneyMovements(period)).rejects.toThrow('HTTP 401');
  });

  it('reads current balances per bank account and cash desk', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { ...bank, СуммаBalance: 1000.555 }, { ...cash, СуммаBalance: 20 }, { ...bank, СуммаBalance: 1 },
    ] }]);
    expect(await reader.moneyBalances()).toEqual([
      { place: { ref: BANK, kind: 'bank' }, amount: 1001.56 },
      { place: { ref: CASH, kind: 'cash' }, amount: 20 },
    ]);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain("AccumulationRegister_ДенежныеСредства/Balance(Dimensions='БанковскийСчетКасса')");
  });

  it('reads cash flow items with folders and predefined names', async () => {
    const { reader } = mockedReader([{ value: [
      { Ref_Key: ITEM, Description: ' Зарплата ', Parent_Key: PLAN, IsFolder: false, DeletionMark: true },
      { Ref_Key: PLAN, Description: 'Расходы', Parent_Key: EMPTY, IsFolder: true, PredefinedDataName: 'Прочее' },
    ] }]);
    expect(await reader.cashflowItems()).toEqual([
      { ref: ITEM.toLowerCase(), title: 'Зарплата', parentRef: PLAN, isFolder: false, predefined: null },
      { ref: PLAN, title: 'Расходы', parentRef: null, isFolder: true, predefined: 'Прочее' },
    ]);
  });

  it('asks for own bank accounts by reference only — the catalog also holds counterparties', async () => {
    const { reader, fetcher } = mockedReader([{ value: [{ Ref_Key: BANK, Description: 'Сбербанк, р/с 4070…' }] }]);
    expect(await reader.bankAccountTitles([BANK, BANK, EMPTY, 'не ссылка'])).toEqual([
      { ref: BANK, title: 'Сбербанк, р/с 4070…', parentRef: null, isFolder: false, predefined: null },
    ]);
    const url = decodeURIComponent((fetcher.mock.calls[0] as unknown as [URL])[0].href);
    expect(url).toContain(`Catalog_БанковскиеСчета?`);
    expect(url).toContain(`$filter=Ref_Key eq guid'${BANK}'`);
    expect(await mockedReader([]).reader.bankAccountTitles([EMPTY])).toEqual([]);
  });
});

describe('1C customer balances', () => {
  it('reads Debt/Advance balances by counterparty from the virtual table, ignoring other types', async () => {
    const ref = 'AAAAAAAA-0000-4000-8000-000000000001';
    const { reader, fetcher } = mockedReader([{ value: [
      { Контрагент_Key: ref, ТипРасчетов: 'Долг', СуммаBalance: 1500.5 },
      { Контрагент_Key: ref, ТипРасчетов: 'Аванс', СуммаBalance: -200 },
      { Контрагент_Key: ref, ТипРасчетов: 'Прочее', СуммаBalance: 7 },
    ] }]);
    expect(await reader.customerBalances()).toEqual([
      { partyRef: ref.toLowerCase(), kind: 'debt', amount: 1500.5 },
      { partyRef: ref.toLowerCase(), kind: 'advance', amount: -200 },
    ]);
    const url = String((fetcher.mock.calls[0] as unknown[])[0]);
    expect(decodeURIComponent(url)).toContain("AccumulationRegister_РасчетыСПокупателями/Balance(Dimensions='Контрагент,ТипРасчетов')");
    expect(url.startsWith('https://1cfresh.com/a/sbm/123/odata/standard.odata/')).toBe(true);
  });
  it('rejects a malformed balance row instead of importing a partial picture', async () => {
    const { reader } = mockedReader([{ value: [{ Контрагент_Key: 'not-a-uuid', ТипРасчетов: 'Долг', СуммаBalance: 1 }] }]);
    await expect(reader.customerBalances()).rejects.toThrow('Invalid 1C balance row');
  });
});

describe('1C settlements and invoices for the finance section', () => {
  const PARTY = 'AAAAAAAA-0000-4000-8000-000000000011', OTHER = 'aaaaaaaa-0000-4000-8000-000000000012';
  const INV = 'aaaaaaaa-0000-4000-8000-000000000013', SUP = 'aaaaaaaa-0000-4000-8000-000000000014';
  const EMPTY = '00000000-0000-0000-0000-000000000000';
  const url = (fetcher: ReturnType<typeof mockedReader>['fetcher'], i = 0) =>
    decodeURIComponent((fetcher.mock.calls[i] as unknown as [URL])[0].href);

  it('reads settlement balances per counterparty, folding contracts and documents', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { Контрагент_Key: PARTY, СуммаBalance: 100.004 }, { Контрагент_Key: PARTY, СуммаBalance: -30 }, { Контрагент_Key: OTHER, СуммаBalance: -5 },
    ] }]);
    expect(await reader.settlementBalances('suppliers')).toEqual([
      { partyRef: PARTY.toLowerCase(), amount: 70 }, { partyRef: OTHER, amount: -5 },
    ]);
    expect(url(fetcher)).toContain("AccumulationRegister_РасчетыСПоставщиками/Balance(Dimensions='Контрагент')");
    await expect(mockedReader([{ value: [{ Контрагент_Key: PARTY, СуммаBalance: '1' }] }]).reader.settlementBalances('customers'))
      .rejects.toThrow('Invalid 1C settlement balance');
  });

  it('reads settlement records since a date with their type, skipping inactive ones', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { Period: '2026-10-05T10:00:00', RecordType: 'Receipt', Active: true, Контрагент_Key: PARTY, ТипРасчетов: 'Долг', Сумма: 10.004 },
      { Period: '2026-10-06T10:00:00', RecordType: 'Expense', Контрагент_Key: PARTY, ТипРасчетов: 'Аванс', Сумма: 4 },
      { Period: '2026-10-07T10:00:00', RecordType: 'Receipt', Active: false, Контрагент_Key: PARTY, ТипРасчетов: 'Долг', Сумма: 9 },
    ] }]);
    expect(await reader.settlementRecords('customers', new Date('2025-10-01T00:00:00Z'))).toEqual([
      { date: '2026-10-05', partyRef: PARTY.toLowerCase(), receipt: true, type: 'debt', amount: 10 },
      { date: '2026-10-06', partyRef: PARTY.toLowerCase(), receipt: false, type: 'advance', amount: 4 },
    ]);
    expect(url(fetcher)).toContain('AccumulationRegister_РасчетыСПокупателями_RecordType?');
    expect(url(fetcher)).toContain("$filter=Period ge datetime'2025-10-01T00:00:00'");
    expect(url(fetcher)).toContain('ТипРасчетов');
    const other = mockedReader([{ value: [{ Period: '2026-10-05T00:00:00', RecordType: 'Receipt', Контрагент_Key: OTHER, Сумма: 1 }] }]);
    expect(await other.reader.settlementRecords('other', new Date('2025-10-01T00:00:00Z'))).toEqual([
      { date: '2026-10-05', partyRef: OTHER, receipt: true, type: null, amount: 1 },
    ]);
    expect(url(other.fetcher)).not.toContain('ТипРасчетов');
    await expect(mockedReader([{ value: [], 'odata.nextLink': 'https://1cfresh.com/next' }]).reader.settlementRecords('suppliers', new Date()))
      .rejects.toThrow('1C safety limit exceeded');
  });

  it('суммирует движения только в пределах одного вида счёта', async () => {
    const { reader } = mockedReader([{ value: [
      { СчетНаОплату: INV, СчетНаОплату_Type: 'StandardODATA.Document_СчетНаОплату', СуммаTurnover: 150 },
      { СчетНаОплату: INV, СчетНаОплату_Type: 'StandardODATA.Document_СчетНаОплатуПоставщика', СуммаTurnover: 50 },
      { СчетНаОплату: INV, СчетНаОплату_Type: 'StandardODATA.Document_СчетНаОплату', СуммаОплатыTurnover: 30 },
    ] }]);
    expect(await reader.invoiceRests()).toEqual([
      { ref: INV, kind: 'customer', rest: 120 }, { ref: INV, kind: 'supplier', rest: 50 },
    ]);
  });

  it('computes what is left to pay per invoice and ignores orders and unknown types', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { СчетНаОплату: INV, СчетНаОплату_Type: 'StandardODATA.Document_СчетНаОплату', СуммаTurnover: 100, СуммаОплатыTurnover: 30, СуммаАвансаTurnover: 20.004 },
      { СчетНаОплату: SUP, СчетНаОплату_Type: 'StandardODATA.Document_СчетНаОплатуПоставщика', СуммаTurnover: 50 },
      { СчетНаОплату: OTHER, СчетНаОплату_Type: 'StandardODATA.Document_ЗаказПокупателя', СуммаTurnover: 70 },
      { СчетНаОплату: EMPTY, СчетНаОплату_Type: 'StandardODATA.Document_СчетНаОплату', СуммаTurnover: 1 },
    ] }]);
    expect(await reader.invoiceRests()).toEqual([
      { ref: INV, kind: 'customer', rest: 50 }, { ref: SUP, kind: 'supplier', rest: 50 },
    ]);
    expect(url(fetcher)).toContain("AccumulationRegister_ОплатаСчетовИЗаказов/Turnovers(Dimensions='СчетНаОплату')");
  });

  it('reads invoices by reference with due date and payment stages, empty 1C dates as null', async () => {
    const refs = Array.from({ length: 41 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(200 + i).padStart(12, '0')}`);
    const { reader, fetcher } = mockedReader([
      { value: [{
        Ref_Key: String(refs[0]).toUpperCase(), Number: ' 0000-000123 ', Date: '2026-10-01T12:00:00', Posted: true, DeletionMark: false,
        Контрагент_Key: PARTY, СуммаДокумента: 120, ОплатаДо: '0001-01-01T00:00:00',
        ПлатежныйКалендарь: [{ ДатаОплаты: '2026-10-10T00:00:00', СуммаОплаты: 60 }, { ДатаОплаты: '0001-01-01T00:00:00', СуммаОплаты: 1 }],
      }] },
      { value: [] },
    ]);
    expect(await reader.invoiceDocuments('customer', [...refs, EMPTY])).toEqual([{
      ref: refs[0], kind: 'customer', number: '0000-000123', date: '2026-10-01', partyRef: PARTY.toLowerCase(), dueDate: null,
      posted: true, deleted: false, total: 120, stages: [{ date: '2026-10-10', amount: 60 }],
    }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(url(fetcher)).toContain('Document_СчетНаОплату?');
    expect(url(fetcher)).toContain('ОплатаДо');
    const supplier = mockedReader([{ value: [] }]);
    await supplier.reader.invoiceDocuments('supplier', [SUP]);
    expect(url(supplier.fetcher)).toContain('Document_СчетНаОплатуПоставщика?');
    expect(url(supplier.fetcher)).not.toContain('ОплатаДо');
  });
});

describe('1C balances for «Хватит ли денег» and cash-basis income', () => {
  const A = 'AAAAAAAA-0000-4000-8000-000000000021', B = 'aaaaaaaa-0000-4000-8000-000000000022';
  const url = (fetcher: ReturnType<typeof mockedReader>['fetcher'], i = 0) =>
    decodeURIComponent((fetcher.mock.calls[i] as unknown as [URL])[0].href);

  it('reads a register balance by its main dimension, folding the rest', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { СчетУчета_Key: A, СуммаBalance: 10.004 }, { СчетУчета_Key: A, СуммаBalance: 5 }, { СчетУчета_Key: B, СуммаBalance: -1 },
    ] }]);
    expect(await reader.registerBalances('inventory')).toEqual([{ ref: A.toLowerCase(), amount: 15 }, { ref: B, amount: -1 }]);
    expect(url(fetcher)).toContain("AccumulationRegister_Запасы/Balance(Dimensions='СчетУчета')");
    const payroll = mockedReader([{ value: [{ Сотрудник_Key: B, СуммаBalance: -3 }] }]);
    expect(await payroll.reader.registerBalances('payroll')).toEqual([{ ref: B, amount: -3 }]);
    expect(url(payroll.fetcher)).toContain("AccumulationRegister_РасчетыСПерсоналом/Balance(Dimensions='Сотрудник')");
    await expect(reader.registerBalances('чужой' as never)).rejects.toThrow('Unsupported 1C entity');
  });

  it('reads loans per contract with principal and interest', async () => {
    const { reader, fetcher } = mockedReader([{ value: [
      { ДоговорКредитаЗайма_Key: A, ВидДоговора: 'КредитПолученный', ОсновнойДолгBalance: -5000, ПроцентыBalance: 156.004 },
      { ДоговорКредитаЗайма_Key: B, ВидДоговора: 'КредитПолученный', ОсновнойДолгBalance: 950 },
    ] }]);
    expect(await reader.loanBalances()).toEqual([
      { contractRef: A.toLowerCase(), kind: 'КредитПолученный', principal: -5000, interest: 156 },
      { contractRef: B, kind: 'КредитПолученный', principal: 950, interest: 0 },
    ]);
    expect(url(fetcher)).toContain("AccumulationRegister_РасчетыПоКредитамИЗаймам/Balance(Dimensions='ДоговорКредитаЗайма,ВидДоговора')");
  });

  it('reads cash-basis income and expenses of a period per cash flow item', async () => {
    const period = { from: new Date('2026-09-01T00:00:00Z'), to: new Date('2026-09-30T23:59:59Z') };
    const { reader, fetcher } = mockedReader([{ value: [
      { Статья_Key: A, СуммаДоходовTurnover: 100.004, СуммаРасходовTurnover: 0 }, { Статья_Key: A, СуммаДоходовTurnover: 1 },
      { Статья_Key: B, СуммаРасходовTurnover: 40 },
    ] }]);
    expect(await reader.cashMethodTurnovers(period)).toEqual([
      { itemRef: A.toLowerCase(), income: 101, outcome: 0 }, { itemRef: B, income: 0, outcome: 40 },
    ]);
    expect(url(fetcher)).toContain("AccumulationRegister_ДоходыИРасходыКассовыйМетод/Turnovers(StartPeriod=datetime'2026-09-01T00:00:00',"
      + "EndPeriod=datetime'2026-09-30T23:59:59',Dimensions='Статья')");
  });
});
