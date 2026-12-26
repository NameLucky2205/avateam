import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnecReader, type OnecDocumentSource } from '../integrations/onec.js';
import { controlReport } from './control-report.js';

const zero = '00000000-0000-0000-0000-000000000000';
const guid = (n: number) => 'aa000000-0000-4000-8000-' + String(n).padStart(12, '0');
const rub = guid(9);
const purpose = 'Оплата за электроэнергию по договору';
const month = '2026-01';

function doc(n: number, period = month) {
  return {
    Ref_Key: guid(n), Number: String(n), Date: period + '-09T10:00:00', Posted: true, DeletionMark: false,
    СуммаДокумента: 100.15, НазначениеПлатежа: purpose,
  };
}
function supplier(n: number, period = month) {
  return {
    ...doc(n, period), ВидОперации: 'ОплатаПоставщику', Организация_Key: guid(6), ВалютаДокумента_Key: rub,
    Контрагент: guid(7), Контрагент_Type: 'StandardODATA.Catalog_Контрагенты',
    ДокументОснование: '', ДокументОснование_Type: 'StandardODATA.Undefined',
    ДоговорКонтрагента_Key: guid(8), РасшифровкаПлатежа: [] as { ДоговорКонтрагента_Key: string; СчетНаОплату_Key: string }[],
  };
}
function unfDoc(n: number) {
  return { ...doc(n), Контрагент_Key: guid(11), ВалютаДенежныхСредств_Key: guid(10) };
}

type Fixture = Partial<Record<Parameters<OnecReader['financeDocuments']>[0], OnecDocumentSource[] | Error>>;
function readers(data: Fixture) {
  const sources = ['ea', 'sbm'].map(app => {
    const reader = new OnecReader({ baseUrl: 'https://1cfresh.com/a/' + app + '/123/odata/standard.odata/', username: 'test', password: 'test' },
      async () => { throw new Error('No external requests in unit tests'); });
    vi.spyOn(reader, 'financeDocuments').mockImplementation(async (kind, period) => {
      if ((app === 'sbm') !== kind.startsWith('unf')) throw new Error('Wrong source');
      const rows = data[kind];
      if (rows instanceof Error) throw rows;
      return rows?.filter(r => String(r.Date).startsWith(period)) ?? [];
    });
    vi.spyOn(reader, 'partyTitles').mockImplementation(async (_, refs) =>
      refs.map(ref => ({ ref, title: 'Поставщик', parentRef: null, isFolder: false, predefined: null })));
    vi.spyOn(reader, 'currencies').mockResolvedValue([{ Ref_Key: guid(10), Code: '643' }]);
    return reader;
  });
  return { bp: sources[0]!, unf: sources[1]! };
}

beforeEach(() => { vi.stubEnv('ONEC_ACCOUNTING_RUB_REF', rub); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('финансовый контроль', () => {
  it('сопоставляет один к одному без суммирования или сравнения ссылок разных баз', async () => {
    const { bp, unf } = readers({
      bpOutcome: [supplier(1), { ...supplier(2), СуммаДокумента: 120 }],
      unfOutcome: [{ ...unfDoc(3), НазначениеПлатежа: '  ОПЛАТА  за электроэнергию по договору ' }],
      unfIncome: [{ ...unfDoc(4), СуммаДокумента: 120 }],
    });
    const report = await controlReport(bp, unf, month, '2026-01-21');
    expect(report.summary).toEqual({ accounting: 2, unf: 2, matched: 1, exactPayments: 1, accountingOnly: 1, unfOnly: 1 });
    expect(report.findings.filter(r => r.kind === 'reconciliation').map(r => r.document).sort()).toEqual(['2', '4']);
    expect(JSON.stringify(report)).not.toContain('aa000000-');
    expect(bp.currencies).not.toHaveBeenCalled();
  });

  it('проверяет название контрагента даже у единственной пары и не склеивает неизвестных', async () => {
    const { bp, unf } = readers({ bpOutcome: [supplier(1)], unfOutcome: [unfDoc(2)] });
    const read = () => controlReport(bp, unf, month, '2026-01-21');
    const party = { ref: guid(11), title: 'Другой', parentRef: null, isFolder: false, predefined: null };
    vi.mocked(unf.partyTitles).mockResolvedValue([party]);
    const result = await read();
    expect(result.summary).toMatchObject({ exactPayments: 1, matched: 0, accountingOnly: 1, unfOnly: 1 });
    expect(result.findings.filter(r => r.kind === 'reconciliation')).toHaveLength(2);
    expect(result.findings.some(r => r.description.includes('Другой'))).toBe(true);
    vi.mocked(bp.partyTitles).mockResolvedValue([{ ...party, ref: guid(7), title: 'ООО «ДРУГОЙ»' }]);
    vi.mocked(unf.partyTitles).mockResolvedValue([{ ...party, title: 'Другой, ООО' }]);
    expect((await read()).summary.matched).toBe(1);
    vi.mocked(bp.partyTitles).mockResolvedValue([]);
    vi.mocked(unf.partyTitles).mockResolvedValue([]);
    expect((await read()).summary.matched).toBe(0);
  });

  it('не выбирает первый из одинаковых платежей, отдельно показывает возможный дубль', async () => {
    const data = [supplier(1), supplier(2)];
    const { bp, unf } = readers({ bpOutcome: data, unfOutcome: [unfDoc(3)] });
    const read = () => controlReport(bp, unf, month, '2026-01-21');
    const first = await read();
    expect(first.summary).toMatchObject({ matched: 0, accountingOnly: 2, unfOnly: 1 });
    expect(first.findings.filter(r => r.kind === 'duplicate')).toHaveLength(1);
    expect(new Set(first.findings.map(r => r.id)).size).toBe(first.findings.length);
    data.reverse();
    expect((await read()).findings).toEqual(first.findings);
    data[0]!.СуммаДокумента = 1;
    const updated = await read();
    expect(updated.findings.some(r => r.kind === 'duplicate')).toBe(false);
    expect(updated.summary.matched).toBe(1);
    expect(updated.findings.filter(r => r.document === '2').every(r => !first.findings.some(old => old.id === r.id))).toBe(true);
  });

  it('не сопоставляет суммы с неизвестной валютой и коротким назначением', async () => {
    const { bp, unf } = readers({
      bpOutcome: [{ ...supplier(1), ВалютаДокумента_Key: guid(4) }, { ...supplier(2), НазначениеПлатежа: 'Оплата' }],
      unfOutcome: [unfDoc(3), { ...unfDoc(5), НазначениеПлатежа: 'Оплата' }],
    });
    const report = await controlReport(bp, unf, month, '2026-01-21');
    expect(report.summary.matched).toBe(0);
    expect(report.warnings.join(' ')).toContain('валюты');
    expect(report.findings.some(f => f.currency === 'валюта неизвестна')).toBe(true);
  });

  it('учитывает договор из расшифровки и поступление по общему счёту, проверяет каждый счёт', async () => {
    const invoice = { ДоговорКонтрагента_Key: guid(8), СчетНаОплату_Key: guid(15) };
    const payment = { ...supplier(1), ДоговорКонтрагента_Key: zero, РасшифровкаПлатежа: [invoice] };
    const receipt = {
      ...doc(3, '2025-12'), Организация_Key: guid(6), ВалютаДокумента_Key: rub, Контрагент_Key: guid(7),
      ДоговорКонтрагента_Key: guid(8), СчетНаОплатуПоставщика_Key: guid(15),
    };
    const { bp } = readers({ bpOutcome: [payment], receipts: [receipt] });
    const read = () => controlReport(bp, null, month, '2026-01-21');
    expect((await read()).findings).toEqual([]);
    payment.РасшифровкаПлатежа.push({ ...invoice, СчетНаОплату_Key: zero });
    expect((await read()).findings.map(r => r.kind)).toEqual(['closing']);
    payment.РасшифровкаПлатежа.pop();
    payment.РасшифровкаПлатежа.push({ ...invoice, СчетНаОплату_Key: guid(16) });
    expect((await read()).findings.map(r => r.kind)).toEqual(['closing']);
    payment.РасшифровкаПлатежа = [];
    expect((await read()).findings.map(r => r.kind).sort()).toEqual(['agreement', 'closing']);
    payment.ДокументОснование = receipt.Ref_Key;
    payment.ДокументОснование_Type = 'StandardODATA.Document_ПоступлениеТоваровУслуг';
    expect((await read()).findings.map(r => r.kind)).toEqual(['agreement']);
    receipt.Организация_Key = guid(19);
    expect((await read()).findings.some(r => r.kind === 'closing')).toBe(true);
  });

  it('по каждому счёту проверяет его собственный договор даже при наличии основания', async () => {
    const payment = { ...supplier(1), ДокументОснование: guid(3),
      ДокументОснование_Type: 'StandardODATA.Document_ПоступлениеТоваровУслуг',
      РасшифровкаПлатежа: [
        { ДоговорКонтрагента_Key: guid(8), СчетНаОплату_Key: guid(15) },
        { ДоговорКонтрагента_Key: guid(9), СчетНаОплату_Key: guid(16) },
      ] };
    const first = { ...doc(2), Организация_Key: guid(6), ВалютаДокумента_Key: rub, Контрагент_Key: guid(7),
      ДоговорКонтрагента_Key: guid(9), СчетНаОплатуПоставщика_Key: guid(15) };
    const second = { ...first, ...doc(3), СчетНаОплатуПоставщика_Key: guid(16) };
    const { bp } = readers({ bpOutcome: [payment], receipts: [first, second] });
    const read = () => controlReport(bp, null, month, '2026-01-21');
    expect((await read()).findings.map(r => r.kind)).toEqual(['closing']);
    first.ДоговорКонтрагента_Key = guid(8);
    expect((await read()).findings).toEqual([]);
  });

  it('отдельно проверяет нетипичную сумму регулярного платежа без известной категории', async () => {
    const rows = ['2025-10', '2025-11', '2025-12', month].map((m, n) => ({
      ...supplier(n + 1, m), НазначениеПлатежа: 'Оплата по договору', СуммаДокумента: n === 3 ? 1 : 10000,
    }));
    const { bp } = readers({ bpOutcome: rows });
    const read = () => controlReport(bp, null, month, '2026-01-21');
    const result = await read();
    expect(result.recurring[0]?.status).toBe('check');
    expect(result.findings.find(r => r.kind === 'recurring')).toMatchObject({ document: '4', amount: 1 });
    rows[3]!.СуммаДокумента = 10100;
    expect((await read()).recurring[0]?.status).toBe('paid');
  });

  it('различает ожидаемую, пропущенную и найденную регулярную оплату с переходом года', async () => {
    const rows = [supplier(1, '2025-10'), supplier(2, '2025-12')];
    const { bp } = readers({ bpOutcome: rows });
    const read = (day: string) => controlReport(bp, null, month, day);
    expect((await read('2026-01-12')).recurring[0]?.status).toBe('expected');
    const report = await read('2026-01-13');
    expect(report.recurring[0]?.status).toBe('missing');
    expect(report.recurring[0]?.history.map(p => p.amount)).toEqual([100.15, null, 100.15, null]);
    expect(report.findings[0]).toMatchObject({ kind: 'recurring', document: '2' });
    rows.push(supplier(3), supplier(4));
    const paid = await read('2026-01-13');
    expect(paid.recurring[0]?.status).toBe('paid');
    expect(paid.recurring[0]?.history.at(-1)?.amount).toBe(200.3);
    expect(paid.findings.some(r => r.kind === 'recurring')).toBe(false);
  });

  it('не считает случайные закупки регулярными и не создаёт ложные вопросы при сбое источника', async () => {
    const { bp, unf } = readers({
      bpOutcome: ['2025-10', '2025-11', '2025-12', month].map((m, n) => ({
        ...supplier(n + 1, m), НазначениеПлатежа: 'Покупка материалов', СуммаДокумента: n + 1,
      })),
      unfIncome: new Error('private data'), receipts: new Error('private data'),
    });
    const report = await controlReport(bp, unf, month, '2026-01-21');
    expect(report.summary).toEqual({ accounting: 1, unf: null, matched: null, exactPayments: null, accountingOnly: null, unfOnly: null });
    expect(report.findings).toEqual([]);
    expect(report.recurring).toEqual([]);
    expect(report.warnings).toHaveLength(2);
    expect(JSON.stringify(report)).not.toContain('private data');
    vi.mocked(bp.financeDocuments).mockRejectedValueOnce(new Error('No bank'));
    await expect(controlReport(bp, unf, month, '2026-01-21')).rejects.toThrow('No bank');
  });

  it('не объявляет пропуск при неполной истории и сбое справочника', async () => {
    const { bp, unf } = readers({ bpOutcome: [supplier(1, '2025-11'), supplier(2, '2025-12'), supplier(3)] });
    const read = vi.mocked(bp.financeDocuments).getMockImplementation()!;
    vi.mocked(bp.financeDocuments).mockImplementation((kind, m) => m === '2025-10' ? Promise.reject(new Error('timeout')) : read(kind, m));
    vi.mocked(bp.partyTitles).mockRejectedValueOnce(new Error('No catalog'));
    const report = await controlReport(bp, unf, month, '2026-01-21');
    expect(report.recurring).toEqual([]);
    expect(report.warnings.join(' ')).toContain('три предыдущих месяца');
    expect(report.warnings.join(' ')).toContain('названий');
    expect(report.summary.accountingOnly).toBe(1);
  });
});
