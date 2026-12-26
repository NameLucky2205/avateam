import { describe, expect, it, vi } from 'vitest';
import { OnecReader } from '../integrations/onec.js';
import { accountingReaderFor, onecReaderFor } from '../integrations/onec-documents.js';
import { accountingBankReport } from './accounting-bank.js';

const env = {
  ONEC_ACCOUNT_ID: '7', ONEC_USERNAME: 'example', ONEC_PASSWORD: 'example',
  ONEC_BASE_URL: 'https://1cfresh.com/a/sbm/123/odata/standard.odata/',
  ONEC_ACCOUNTING_BASE_URL: 'https://1cfresh.com/a/ea/456/odata/standard.odata/',
};
const rub = 'aaaaaaaa-0000-4000-8000-000000000001';
const other = 'bbbbbbbb-0000-4000-8000-000000000002';
const row = {
  Ref_Key: 'cccccccc-0000-4000-8000-000000000003', Date: '2025-12-31T23:59:59', Number: '123',
  DeletionMark: false, Posted: true, ВидОперации: 'ОплатаПоставщику', СуммаДокумента: 0.1,
  ВалютаДокумента_Key: rub, НазначениеПлатежа: 'вода', Контрагент: other,
  Контрагент_Type: 'StandardODATA.Catalog_Контрагенты',
};

function setup(income: object[], outcome: object[], countChange = 0) {
  const calls: URL[] = [];
  let checks = 0;
  const transport = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    if (init?.method !== 'GET' || init.redirect !== 'error' || !url.href.startsWith(env.ONEC_ACCOUNTING_BASE_URL)) {
      throw new Error('Forbidden request');
    }
    const entity = decodeURIComponent(url.pathname.split('/')[6]!);
    if (entity === 'Catalog_Контрагенты') {
      return Response.json({ value: [{ Ref_Key: other, Description: 'Водоканал' }] });
    }
    const data = entity === 'Document_ПоступлениеНаРасчетныйСчет' ? income
      : entity === 'Document_СписаниеСРасчетногоСчета' ? outcome : null;
    if (!data) throw new Error('Unexpected entity');
    if (url.pathname.endsWith('/$count')) {
      if (data === income) checks++;
      return new Response(String(data.length + (data === income && checks > 1 ? countChange : 0)));
    }
    const offset = Number(url.searchParams.get('$skip'));
    return Response.json({ value: data.slice(offset, offset + 1), 'odata.nextLink': 'https://example.invalid/' });
  });
  const reader = new OnecReader({ baseUrl: env.ONEC_ACCOUNTING_BASE_URL, username: 'test', password: 'test' }, transport);
  return { reader, calls };
}

describe('отдельный источник банка 1С:Бухгалтерии', () => {
  it('привязан к своему аккаунту, работает без подключения УНФ и никогда не подменяется им', () => {
    expect(accountingReaderFor(7, { ...env, ONEC_BASE_URL: undefined }).source).toBe(env.ONEC_ACCOUNTING_BASE_URL);
    expect(onecReaderFor(7, env).source).toBe(env.ONEC_BASE_URL);
    expect(() => accountingReaderFor(8, env)).toThrow();
    for (const base of [undefined, env.ONEC_BASE_URL, 'https://example.invalid/a/ea/456/odata/standard.odata/']) {
      expect(() => accountingReaderFor(7, { ...env, ONEC_ACCOUNTING_BASE_URL: base })).toThrow();
    }
    expect(() => accountingReaderFor(7, { ...env, ONEC_BASE_URL: env.ONEC_ACCOUNTING_BASE_URL.slice(0, -1) })).toThrow();
    expect(() => accountingReaderFor(7, { ...env, ONEC_BASE_URL: 'https://1CFRESH.com:443/a/ea/456/odata/standard.odata' })).toThrow();
    expect(() => onecReaderFor(7, env).accountingBankDocuments('income', '2025-10')).toThrow();
  });

  it('считает шапку один раз, сохраняет разные документы с одинаковыми датами и суммами', async () => {
    const split = { ...row, РасшифровкаПлатежа: [{ СуммаПлатежа: 0.03 }, { СуммаПлатежа: 0.07 }] };
    const { reader, calls } = setup([split, { ...row, Ref_Key: other }], [{ ...row, СуммаДокумента: 0.3 }]);
    const report = await accountingBankReport(reader, '2025-12', rub.toUpperCase());
    expect(report.source).toBe('accounting');
    expect(report.totals).toEqual([{ currency: 'RUB', income: 0.2, outcome: 0.3, net: -0.1, count: 3 }]);
    expect(new Set(report.rows.map(r => r.id)).size).toBe(3);
    expect(report.rows[0]).toMatchObject({ date: '2025-12-31', party: 'Водоканал', purpose: 'вода' });
    expect(JSON.stringify(report)).not.toMatch(/1cfresh|СуммаДокумента|bbbbbbbb/);
    const requests = calls.filter(u => decodeURIComponent(u.pathname).includes('/Document_'));
    expect(requests.some(u => u.searchParams.get('$skip') === '1')).toBe(true);
    for (const u of requests) {
      expect(u.searchParams.get('$filter')).toBe("DeletionMark eq false and Posted eq true and Date ge datetime'2025-12-01T00:00:00' and Date lt datetime'2026-01-01T00:00:00'");
      expect(u.searchParams.get('$select') ?? '').not.toContain('Расшифровка');
      expect(u.href).not.toContain('+');
    }
    expect((await accountingBankReport(reader, '2025-12', rub)).rows).toEqual(report.rows);
  });

  it('не смешивает валюты без кода и не раскрывает данные физлиц через справочник контрагентов', async () => {
    const physical = { ...row, Контрагент_Type: 'StandardODATA.Catalog_ФизическиеЛица' };
    const { reader, calls } = setup([physical], [{ ...physical, ВалютаДокумента_Key: other }]);
    const report = await accountingBankReport(reader, '2025-12', '');
    expect(report.totals.map(t => t.currency)).toEqual(['Валюта №1', 'Валюта №2']);
    expect(report.rows.every(p => p.party === '')).toBe(true);
    expect(calls.some(u => u.href.includes('Catalog_'))).toBe(false);
  });

  it('при недоступности названий сохраняет полные обороты и сообщает об ограничении поиска', async () => {
    const { reader } = setup([row], []);
    vi.spyOn(reader, 'partyTitles').mockRejectedValueOnce(new Error('No directory'));
    const report = await accountingBankReport(reader, '2025-12', rub);
    expect(report.partyNamesIncomplete).toBe(true);
    expect(report.rows[0]).toMatchObject({ party: '', amount: 0.1, purpose: 'вода' });
    expect(report.totals[0]).toMatchObject({ count: 1, income: 0.1 });
  });

  it('отличает пустой месяц от ошибки чтения или дублированной страницы', async () => {
    const empty = setup([], []);
    expect(await accountingBankReport(empty.reader, '2025-12', rub)).toMatchObject({ totals: [], rows: [] });
    for (const bad of [{ Posted: false }, { DeletionMark: true }, { Date: '2025-11-30' },
      { СуммаДокумента: 1.234 }, { ВалютаДокумента_Key: '' }]) {
      await expect(accountingBankReport(setup([row], [{ ...row, ...bad }]).reader, '2025-12', rub)).rejects.toThrow();
    }
    await expect(accountingBankReport(setup([row, { ...row, Ref_Key: row.Ref_Key.toUpperCase() }], []).reader, '2025-12', rub)).rejects.toThrow('Inconsistent');
    await expect(accountingBankReport(setup([row], [], 1).reader, '2025-12', rub)).rejects.toThrow('count changed');
    expect(() => empty.reader.accountingBankDocuments('income', '2026-13')).toThrow();
  });
});
