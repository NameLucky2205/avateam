import { describe, expect, it, vi } from 'vitest';
import { OnecReader } from './onec.js';

function setup(app: 'sbm' | 'ea', data: Record<string, unknown> = {}) {
  const calls: URL[] = [];
  const baseUrl = 'https://1cfresh.com/a/' + app + '/123/odata/standard.odata/';
  const get = vi.fn(async (input: Parameters<typeof fetch>[0], opts?: RequestInit) => {
    const url = new URL(String(input));
    if (opts?.method !== 'GET' || opts.redirect !== 'error' || !url.href.startsWith(baseUrl)) throw new Error('Invalid request');
    calls.push(url);
    if (url.pathname.endsWith('/$count')) return new Response('1');
    return Response.json({ value: [{
      Ref_Key: '00000000-0000-4000-8000-000000000099', DeletionMark: false, Posted: true, ...data,
    }] });
  });
  return { reader: new OnecReader({ baseUrl, username: 'test', password: 'test' }, get), calls };
}

describe('периоды и разделение наборов 1С', () => {
  it('ограничивает период зарплаты и выбирает из выписки только зарплатные списания БП', async () => {
    const bp = setup('ea', { Date: '2025-11-18T10:00:00' });
    await bp.reader.financeDocuments('salaryPayments', '2026-01', '2025-10');
    const query = bp.calls[1]!.searchParams;
    expect(query.get('$filter')).toContain("Date ge datetime'2025-10-01T00:00:00' and Date lt datetime'2026-02-01T00:00:00'");
    expect(query.get('$filter')).toContain("and (ВидОперации eq 'ПеречислениеЗП' or ВидОперации eq 'ПеречислениеЗаработнойПлатыРаботнику')");
    expect(query.get('$select')).not.toMatch(/Назначение|Счет|Карт/);
    expect(query.get('$select')).toContain('ПеречислениеЗаработнойПлаты/Ведомость_Type');
    expect(query.get('$select')).toContain('Организация_Key');
    expect(() => setup('sbm').reader.financeDocuments('salaryPayments', '2026-01')).toThrow();
    expect(() => bp.reader.financeDocuments('payroll', '2026-01', '2026-03')).toThrow();
    expect(() => bp.reader.financeDocuments('bankOutcome', '2026-01', '2025-10')).toThrow();
    await expect(bp.reader.financeDocuments('salaryPayments', '2026-01')).rejects.toThrow();
  });

  it('получает только связи выбранных сотрудников с физлицами через GET в БП', async () => {
    const bp = setup('ea', { ФизическоеЛицо_Key: guid(22) });
    const key = '00000000-0000-4000-8000-000000000099';
    const result = await bp.reader.payrollPeople([key, key.toUpperCase()]);
    expect(result.get(key)).toBe(guid(22));
    expect(bp.calls).toHaveLength(1);
    expect(bp.calls[0]!.searchParams.get('$select')).toBe('Ref_Key,ФизическоеЛицо_Key');
    expect(bp.calls[0]!.searchParams.get('$filter')).toBe("Ref_Key eq guid'" + key + "'");
    await expect(bp.reader.payrollPeople([guid(1)])).rejects.toThrow();
    await expect(setup('sbm').reader.payrollPeople([key])).rejects.toThrow();
  });
  it('не распределяет перевод, когда есть другие карточки того же физлица', async () => {
    const bp = setup('ea', { ФизическоеЛицо_Key: guid(22) });
    const keys = await bp.reader.payrollRecipients([guid(22), guid(22)]);
    expect(keys.get(guid(22))).toBe('00000000-0000-4000-8000-000000000099');
    expect(bp.calls[0]!.searchParams.get('$filter')).toBe("ФизическоеЛицо_Key eq guid'" + guid(22) + "'");
    expect(bp.calls[0]!.searchParams.get('$select')).toBe('Ref_Key,ФизическоеЛицо_Key');
    await expect(bp.reader.payrollRecipients([guid(1)])).rejects.toThrow();
    await expect(setup('sbm').reader.payrollRecipients([guid(22)])).rejects.toThrow();
    const baseUrl = 'https://1cfresh.com/a/ea/123/odata/standard.odata/';
    const reader = new OnecReader({ baseUrl, username: 'test', password: 'test' }, async () =>
      Response.json({ value: [1, 2].map(n => ({ Ref_Key: guid(n), ФизическоеЛицо_Key: guid(22) })) }));
    expect((await reader.payrollRecipients([guid(22)])).get(guid(22))).toBeNull();
  });
  it('проверяет приложение до чтения и запрещает произвольный набор', () => {
    const unf = setup('sbm'), bp = setup('ea');
    expect(() => unf.reader.financeDocuments('payroll', '2025-10')).toThrow();
    expect(() => unf.reader.financeDocuments('receipts', '2025-10')).toThrow();
    expect(() => bp.reader.financeDocuments('unfIncome', '2025-10')).toThrow();
    expect(() => bp.reader.financeDocuments('constructor' as never, '2025-10')).toThrow();
    expect(() => bp.reader.financeDocuments('bonus', '2026-99')).toThrow();
    expect([...unf.calls, ...bp.calls]).toHaveLength(0);
  });

  it.each([
    ['payroll', 'МесяцНачисления', 'ea'], ['bonus', 'ПериодРегистрации', 'ea'],
    ['bpOutcome', 'Date', 'ea'], ['unfIncome', 'Date', 'sbm'], ['receipts', 'Date', 'ea'],
  ] as const)('месячный отбор %s и контроль полноты', async (kind, field, app) => {
    const { reader, calls } = setup(app, { [field]: '2025-12-01T00:00:00' });
    expect(await reader.financeDocuments(kind, '2025-12')).toHaveLength(1);
    expect(calls).toHaveLength(3);
    for (const url of calls) {
      expect(url.searchParams.get('$filter')).toBe(`DeletionMark eq false and Posted eq true and ${field} ge datetime'2025-12-01T00:00:00' and ${field} lt datetime'2026-01-01T00:00:00'`);
    }
    expect(calls[1]!.searchParams.get('$select')?.split(',')).toContain(field);
  });

  it('отбрасывает весь результат при нарушении условий отбора', async () => {
    for (const data of [{ Posted: false }, { Date: '2025-02-29T00:00:00' }, { Date: '2025-03-01' }]) {
      const { reader } = setup('ea', { Date: '2025-02-21', ...data });
      await expect(reader.financeDocuments('bpIncome', '2025-02')).rejects.toThrow();
    }
  });
});

const types = 'ChartOfCalculationTypes_Начисления';
const incomes = 'Catalog_ВидыДоходовНДФЛ';
const guid = (n: number) => 'aa000000-0000-4000-8000-' + String(n).padStart(12, '0');
const empty = '00000000-0000-0000-0000-000000000000';
const typeRow = {
  Ref_Key: guid(1), DeletionMark: false, ВАрхиве: true, Description: ' Премия ', PredefinedDataName: '',
  КатегорияНачисленияИлиНеоплаченногоВремени: 'Категория', ВидОперацииПоЗарплате: 'Операция',
  КатегорияДохода: 'Доход', КодДоходаНДФЛ_Key: guid(11),
};

function payrollSetup(reply: (name: string, url: URL) => Response) {
  const calls: URL[] = [];
  const baseUrl = 'https://1cfresh.com/a/ea/123/odata/standard.odata/';
  const reader = new OnecReader({ baseUrl, username: 'test', password: 'test' }, async (input, init) => {
    const url = new URL(String(input));
    if (init?.method !== 'GET' || init.redirect !== 'error' || !url.href.startsWith(baseUrl)) throw new Error('Forbidden request');
    const name = decodeURIComponent(url.href.slice(baseUrl.length).split('?')[0]!);
    if (name !== types && name !== incomes) throw new Error('Unexpected request');
    calls.push(url);
    return reply(name, url);
  });
  return { reader, calls };
}

describe('виды начислений Бухгалтерии', () => {
  it('не читает УНФ, пустые, невалидные и чрезмерные наборы', async () => {
    const unf = setup('sbm'), bp = setup('ea');
    await expect(unf.reader.payrollTypes([guid(1)])).rejects.toThrow();
    await expect(bp.reader.payrollTypes([])).resolves.toEqual({ types: new Map(), taxUnavailable: false });
    for (const refs of [[empty], [guid(1), 'invalid'], Array.from({ length: 2001 }, (_, i) => guid(i))]) {
      await expect(bp.reader.payrollTypes(refs)).rejects.toThrow();
    }
    expect([...unf.calls, ...bp.calls]).toHaveLength(0);
  });

  it('связывает архивный вид и код дохода по ключу, исключает удалённый вид и повтор ссылки', async () => {
    const { reader, calls } = payrollSetup(name => Response.json({ value: name === incomes
      ? [{ Ref_Key: guid(11).toUpperCase(), Code: '2002', DeletionMark: false }]
      : [{ ...typeRow, Ref_Key: guid(2), DeletionMark: true, КодДоходаНДФЛ_Key: guid(12) }, typeRow] }));
    const result = await reader.payrollTypes([guid(1).toUpperCase(), guid(1), guid(2)]);
    expect(result.taxUnavailable).toBe(false);
    expect(result.types.size).toBe(1);
    expect(result.types.get(guid(1))).toEqual({
      title: 'Премия', archived: true, predefined: '', category: 'Категория', operation: 'Операция', incomeCategory: 'Доход', incomeCode: '2002',
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.searchParams.get('$filter')).toBe("Ref_Key eq guid'" + guid(1) + "' or Ref_Key eq guid'" + guid(2) + "'");
    expect(calls[1]!.searchParams.get('$filter')).toBe("Ref_Key eq guid'" + guid(11) + "'");
    expect(calls[0]!.searchParams.get('$select')?.split(',').sort()).toEqual(Object.keys(typeRow).sort());
    expect(calls[1]!.searchParams.get('$select')?.split(',').sort()).toEqual(['Code', 'DeletionMark', 'Ref_Key']);
  });

  it('делит ссылки на порции и пропускает запрос кода при пустой ссылке на доход', async () => {
    const { reader, calls } = payrollSetup((name, url) => {
      if (name !== types) throw new Error('Unexpected query');
      const filter = url.searchParams.get('$filter') ?? '';
      return Response.json({ value: Array.from(filter.matchAll(/guid'([^']+)'/g), m =>
        ({ ...typeRow, Ref_Key: m[1], КодДоходаНДФЛ_Key: empty })) });
    });
    const result = await reader.payrollTypes(Array.from({ length: 55 }, (_, i) => guid(i)));
    expect(result.taxUnavailable).toBe(false);
    expect(result.types.size).toBe(55);
    expect(result.types.get(guid(1))?.incomeCode).toBeNull();
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.length).toBeLessThan(10);
  });

  it('отклоняет чужую ссылку, дубли, обрезанный набор и ошибку чтения видов', async () => {
    for (const response of [
      { value: [] }, { value: [typeRow, typeRow] }, { value: [{ ...typeRow, Ref_Key: guid(2) }] },
      { value: [typeRow], 'odata.nextLink': 'untrusted' }, { value: [typeRow], '@odata.nextLink': 'untrusted' }, null,
    ]) {
      const { reader, calls } = payrollSetup(() => response ? Response.json(response) : new Response(null, { status: 401 }));
      await expect(reader.payrollTypes([guid(1)])).rejects.toThrow();
      expect(calls).toHaveLength(1);
    }
  });

  it('сохраняет виды без подмены кода при отказе или неполном ответе справочника НДФЛ', async () => {
    for (const value of [null, [], [{ Ref_Key: guid(12), Code: '2002', DeletionMark: false }],
      [{ Ref_Key: guid(11), Code: '2002', DeletionMark: true }]]) {
      const { reader } = payrollSetup(name => {
        if (name === types) return Response.json({ value: [typeRow] });
        return value ? Response.json({ value }) : new Response('private response', { status: 401 });
      });
      const result = await reader.payrollTypes([guid(1)]);
      expect(result.taxUnavailable).toBe(true);
      expect(result.types.get(guid(1))).toMatchObject({ title: 'Премия', incomeCode: null });
    }
  });
});
