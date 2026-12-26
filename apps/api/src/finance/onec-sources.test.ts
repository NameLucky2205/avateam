import { describe, expect, it, vi } from 'vitest';
import { bdrSourcesFromOnec, classifyBdrSources, missingForBdr } from './onec-sources.js';
import type { OnecReader } from '../integrations/onec.js';

// Свой БДР строится по данным 1С. Имена регистров зависят от версии УНФ и от
// публикации OData, поэтому отчёт сначала спрашивает базу, что в ней есть.

const env = {
  ONEC_ACCOUNT_ID: '1', ONEC_BASE_URL: 'https://1cfresh.com/a/sbm/123/odata/standard.odata',
  ONEC_USERNAME: 'test', ONEC_PASSWORD: 'secret',
};
const now = new Date('2026-10-27T05:00:00Z');

describe('источники БДР в 1С', () => {
  it('отбирает доходы, расходы, деньги, бюджет и статьи, отбрасывая прочее', () => {
    const got = classifyBdrSources([
      'AccumulationRegister_ДоходыИРасходы', 'AccumulationRegister_ДенежныеСредства',
      'Document_Бюджет', 'ChartOfAccounts_Управленческий', 'Catalog_СтатьиДвиженияДенежныхСредств',
      'Document_РасходСоСчета', 'Document_РасходнаяНакладная', 'Catalog_Контрагенты',
    ]);
    expect(got).toEqual([
      { name: 'AccumulationRegister_ДоходыИРасходы', group: 'income_expense' },
      { name: 'AccumulationRegister_ДенежныеСредства', group: 'money' },
      { name: 'Document_Бюджет', group: 'budget' },
      { name: 'ChartOfAccounts_Управленческий', group: 'analytics' },
      { name: 'Catalog_СтатьиДвиженияДенежныхСредств', group: 'money' },
    ]);
  });

  it('регистр бухгалтерии — источник факта: из его проводок БДР берёт затраты 20, 25, 26', () => {
    expect(classifyBdrSources(['AccountingRegister_Управленческий', 'AccountingRegister_Управленческий_RecordType']))
      .toEqual([
        { name: 'AccountingRegister_Управленческий', group: 'income_expense' },
        { name: 'AccountingRegister_Управленческий_RecordType', group: 'income_expense' },
      ]);
  });

  it('прогноз доходов и расходов — это бюджет, а не факт', () => {
    expect(classifyBdrSources(['AccumulationRegister_ДоходыИРасходыПрогноз'])[0]?.group).toBe('budget');
  });

  it('называет, чего не хватает для БДР, словами, которые понятны администратору 1С', () => {
    expect(missingForBdr([])).toEqual([
      'регистр доходов и расходов — без него нет факта БДР',
      'статьи доходов и расходов (справочник или план счетов)',
      'регистр денежных средств — остатки и движение денег',
    ]);
    expect(missingForBdr(classifyBdrSources([
      'AccumulationRegister_ДоходыИРасходы', 'Catalog_ПрочиеДоходыИРасходы', 'AccumulationRegister_ДенежныеСредства',
    ]))).toEqual([]);
  });

  it('не идёт в 1С без настроенного подключения', async () => {
    const readerFor = vi.fn();
    const got = await bdrSourcesFromOnec(1, {}, readerFor, now);
    expect(got).toMatchObject({ configured: false, status: 'not_configured', sources: [] });
    expect(readerFor).not.toHaveBeenCalled();
  });

  it('пробует поля только нужных наборов и не роняет весь ответ из-за одного', async () => {
    const reader = {
      publishedEntitySets: vi.fn(async () => [
        'AccumulationRegister_ДоходыИРасходы', 'AccumulationRegister_ДенежныеСредства', 'Catalog_Контрагенты',
      ]),
      sampleFields: vi.fn(async (name: string) => {
        if (name === 'AccumulationRegister_ДенежныеСредства') throw new Error('1C returned HTTP 403 (x)');
        return ['СчетУчета_Key', 'СуммаДоходовTurnover', 'СуммаРасходовTurnover'];
      }),
    } as unknown as OnecReader;
    const got = await bdrSourcesFromOnec(1, env, () => reader, now);
    expect(got.published).toBe(3);
    expect(got.sources).toEqual([
      { name: 'AccumulationRegister_ДоходыИРасходы', group: 'income_expense',
        fields: ['СчетУчета_Key', 'СуммаДоходовTurnover', 'СуммаРасходовTurnover'] },
      { name: 'AccumulationRegister_ДенежныеСредства', group: 'money', error: '1C returned HTTP 403 (x)' },
    ]);
    expect(got.missing).toEqual(['статьи доходов и расходов (справочник или план счетов)']);
    const [, published, period] = (reader.sampleFields as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect([...(published as Set<string>)]).toContain('AccumulationRegister_ДоходыИРасходы');
    expect(period).toEqual({ from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-31T23:59:59Z') });
  });
});
