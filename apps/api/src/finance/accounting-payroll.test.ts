import { describe, expect, it, vi } from 'vitest';
import { OnecReader, type OnecDocumentSource } from '../integrations/onec.js';
import { payrollEntities } from '../integrations/onec-payroll-entities.js';
import { accountingPayrollReport } from './accounting-payroll.js';

const key = (n: number) => 'aaabbccc-0000-4000-8000-' + String(n).padStart(12, '0');
const person = key(1), salaryType = key(2), premiumType = key(3);
const current = '2026-01', previous = '2025-12';
const item = (number: number, amount: number, type = salaryType, employee = person) => ({
  LineNumber: String(number), Сотрудник_Key: employee, Начисление_Key: type, Результат: amount,
});
function payroll(month: string, lines: ReturnType<typeof item>[], overrides: Record<string, unknown> = {}) {
  return {
    Ref_Key: key(10), Posted: true, DeletionMark: false, МесяцНачисления: month + '-01T00:00:00',
    ПерваяПоловинаМесяца: false, Начисления: lines, НачисленияПоДоговорам: [],
    Начислено: lines.reduce((n, r) => n + Math.round(r.Результат * 100), 0) / 100, ...overrides,
  };
}
const premium = {
  Ref_Key: key(11), Posted: true, DeletionMark: false, ПериодРегистрации: current + '-01T00:00:00',
  ВидПремии_Key: premiumType, Начислено: 17.76, Начисления: [item(1, 17.76)],
  ЗависимыеНачисления: [item(1, 17.76)],
};
const advance = payroll(current, [item(1, 40)], { Ref_Key: key(12), ПерваяПоловинаМесяца: true });
const before = payroll(previous, [item(1, 80)]);
const regular = payroll(current, [item(1, 100), item(2, 0.1, premiumType), item(3, 0.2, premiumType)]);
const baseUrl = 'https://1cfresh.com/a/ea/123/odata/standard.odata/';

function setup(salaries: OnecDocumentSource[], bonuses: OnecDocumentSource[] = [], prior = true) {
  const calls: URL[] = [];
  const reader = new OnecReader({ baseUrl, username: 'test', password: 'test' }, async (input, init) => {
    const url = new URL(String(input));
    if (!url.href.startsWith(baseUrl) || init?.method !== 'GET' || init.redirect !== 'error') throw new Error('Forbidden request');
    calls.push(url);
    const path = decodeURIComponent(url.pathname);
    if (path.includes('/Catalog_Сотрудники')) return Response.json({ value: [{ Ref_Key: person, Description: 'Тест' }] });
    const spec = Object.values(payrollEntities).find(x => path.includes('/' + x.entity));
    const filter = url.searchParams.get('$filter');
    if (!spec || !filter?.includes('Posted eq true') || !filter.includes('DeletionMark eq false')
      || !filter.includes(spec.dateField + ' ge datetime')) throw new Error('Unexpected query');
    const historical = filter.includes(previous + '-01');
    if (!prior && historical) return new Response('no access', { status: 401 });
    const rows = spec === payrollEntities.payroll ? historical ? [before] : salaries : historical ? [] : bonuses;
    if (path.endsWith('/$count')) return new Response(String(rows.length));
    if (url.searchParams.get('$select') !== spec.fields) throw new Error('Unexpected fields');
    return Response.json({ value: rows });
  });
  return { reader, calls };
}

describe('Начисления 1С:Бухгалтерии', () => {
  it('сводит состав, удержания и расходы за два месяца, прямые выплаты учитывает отдельно', async () => {
    const { reader } = setup([]);
    const physical = key(51);
    const common = { LineNumber: '1', ФизическоеЛицо_Key: physical };
    const document = (month: string, n: number, amount: number) => payroll(month, [
      item(1, amount), item(2, 20, premiumType), item(3, 10, key(4)), item(4, 7.31, key(5)), item(5, 6, key(6)),
    ], {
      Ref_Key: key(n), Удержано: 14.19, Удержания: [item(1, 1.19, key(6), physical)],
      НДФЛ: [{ ...common, Налог: '13', НалогСПревышения: '0',
        НалогСПревышенияПоСтавке18: '0', НалогСПревышенияПоСтавке20: '0', НалогСПревышенияПоСтавке22: '0' }],
      Взносы: [{ ...common, ФФОМС: 0, ТФОМС: 0, ФСС: 0, ФССНесчастныеСлучаи: 0.19,
        ПФРДоПредельнойВеличины: 10, ПФРСПревышения: 0 }],
    });
    const names = ['Оклад', 'Премия', 'Районный коэффициент', 'Компенсация отпуска', 'Материальная помощь'];
    const types = new Map(names.map((title, i) => [key(2 + i), {
      title, predefined: '', category: '', operation: '', incomeCategory: '', archived: false, incomeCode: null,
    }]));
    vi.spyOn(reader, 'payrollTypes').mockResolvedValue({ types, taxUnavailable: false });
    vi.spyOn(reader, 'payrollPeople').mockResolvedValue(new Map([[person, physical]]));
    vi.spyOn(reader, 'payrollRecipients').mockResolvedValue(new Map([[physical, person]]));
    const pay = { Ref_Key: key(93), Posted: true, DeletionMark: false, Date: '2026-01-03T10:00:00',
      ВидОперации: 'ПеречислениеЗаработнойПлатыРаботнику', СуммаДокумента: 80.03, ВалютаДокумента_Key: key(12),
      Контрагент_Type: 'StandardODATA.Catalog_ФизическиеЛица', Контрагент: physical };
    vi.stubEnv('ONEC_ACCOUNTING_RUB_REF', key(12));
    try {
      const read = vi.spyOn(reader, 'financeDocuments').mockImplementation(async (kind, end) => {
        if (kind === 'salaryPayments') return [pay, { ...pay, Ref_Key: key(94), ВидОперации: 'ПеречислениеЗП' }];
        if (kind === 'bonus') return [];
        return end === current ? [document(previous, 20, 100), document(current, 21, 200), advance]
          : [document('2025-11', 19, 100), document('2025-10', 18, 100)];
      });
      const report = await accountingPayrollReport(reader, current, new Map(), previous);
      expect(read).toHaveBeenCalledTimes(5);
      expect(read).toHaveBeenCalledWith('payroll', current, previous);
      expect(read).toHaveBeenCalledWith('payroll', '2025-11', '2025-10');
      expect(report).toMatchObject({
        from: previous, month: current, previousFrom: '2025-10', previousMonth: '2025-11', bankPaid: 160.06,
        documents: { payroll: 2, bonus: 0 },
        trend: [{ month: previous, accrued: 143.31, bonus: 20, cost: 153.5 }, { month: current, accrued: 243.31 }],
        totals: { accrued: 386.62, bonus: 40, cost: 407, net: 358.24, paid: 80.03, previous: 286.62, delta: 100 },
        rows: [{ employee: 'Тест', salary: 300, allowances: 20, bonus: 40, compensation: 14.62, other: 12,
          accrued: 386.62, incomeTax: 26, withheld: 2.38, contributions: 20.38, cost: 407, paid: 80.03,
          net: 358.24, previousCost: 307, previousBonus: 40 }],
      });
      expect(report.types.every(t => t.exampleMonth === previous)).toBe(true);
      expect(JSON.stringify(report)).not.toMatch(/aaabbccc|1cfresh|Сотрудник_Key|ФизическоеЛицо/);
    } finally { vi.unstubAllEnvs(); }
  });

  it('отсутствие взносов в отдельной премии не влияет на затраты по другим сотрудникам', async () => {
    const empty = { НДФЛ: [], Удержано: 0, Удержания: [] };
    const { reader } = setup([
      payroll(current, [item(1, 200), item(2, 100, salaryType, key(8))], { ...empty, Взносы: [] }),
    ], [{ ...premium, ...empty }]);
    const result = await accountingPayrollReport(reader, current);
    expect(result.totals).toMatchObject({ accrued: 317.76, contributions: null, cost: null });
    expect(result.rows.find(row => row.accrued === 100)).toMatchObject({ contributions: 0, cost: 100 });
    expect(result.rows.find(row => row.accrued === 217.76)).toMatchObject({ contributions: null, cost: null });
  });

  it('не подтверждает налог, если в другом документе месяца есть чужая корректировка', async () => {
    const empty = { НДФЛ: [], Удержано: 0, Удержания: [], Взносы: [] };
    const other = key(8);
    const { reader } = setup([
      payroll(current, [item(1, 200)], { ...empty, Удержано: 13, НДФЛ: [{
        LineNumber: '1', ФизическоеЛицо_Key: key(52), Налог: '13', НалогСПревышения: '0',
        НалогСПревышенияПоСтавке18: '0', НалогСПревышенияПоСтавке20: '0', НалогСПревышенияПоСтавке22: '0',
      }] }),
      payroll(current, [item(1, 100, salaryType, other)], { ...empty, Ref_Key: key(30) }),
    ]);
    vi.spyOn(reader, 'payrollPeople').mockResolvedValue(new Map([[person, key(51)], [other, key(52)]]));
    const result = await accountingPayrollReport(reader, current);
    expect(result.totals).toMatchObject({ accrued: 300, incomeTax: null, net: null, cost: 300 });
    expect(result.rows.map(row => row.incomeTax)).toEqual([null, null]);
  });

  it('оставляет пропущенный месяц пустым, сохраняя известные точки и исходную зарплату', async () => {
    const { reader } = setup([regular]);
    vi.spyOn(reader, 'financeDocuments').mockImplementation(async (kind, end) => kind === 'payroll' && end === current ? [regular] : []);
    const report = await accountingPayrollReport(reader, current, new Map(), previous);
    expect(report.trend).toEqual([
      { month: previous, accrued: null, cost: null, bonus: null },
      { month: current, accrued: 100.3, cost: null, bonus: null },
    ]);
    expect(report.totals).toMatchObject({ accrued: null, net: null, cost: null, delta: null });
    expect(report.rows[0]?.accrued).toBeNull();
    expect(report.warnings.join(' ')).toContain(previous);
  });

  it('не относит перевод к новой карточке прежнего сотрудника и изолирует ошибку прошлого периода', async () => {
    const { reader } = setup([]);
    const old = key(8), physical = key(11);
    vi.spyOn(reader, 'payrollPeople').mockImplementation(async refs => new Map(refs.map(r => [r, physical])));
    vi.spyOn(reader, 'payrollRecipients').mockResolvedValue(new Map([[physical, null]]));
    const previousRows = [payroll(previous, [item(1, 200, salaryType, old)])];
    vi.spyOn(reader, 'financeDocuments').mockImplementation(async (kind, end) => {
      if (kind === 'salaryPayments') return [{
        Ref_Key: key(93), Posted: true, DeletionMark: false, Date: '2026-01-03T10:00:00',
        ВидОперации: 'ПеречислениеЗаработнойПлатыРаботнику', СуммаДокумента: 80.03, ВалютаДокумента_Key: key(12),
        Контрагент_Type: 'StandardODATA.Catalog_ФизическиеЛица', Контрагент: physical,
      }];
      if (kind === 'bonus') return [];
      return end === current ? [regular] : previousRows;
    });
    vi.stubEnv('ONEC_ACCOUNTING_RUB_REF', key(12));
    try {
      const report = await accountingPayrollReport(reader, current);
      expect(report.bankPaid).toBe(80.03);
      expect(report.totals).toMatchObject({ paid: null, previous: 200 });
      expect(report.warnings.join(' ')).toContain('только в предыдущем периоде');
      previousRows.push(payroll(previous, [], { Ref_Key: key(15), Удержано: 50 }));
      const checked = await accountingPayrollReport(reader, current);
      expect(checked.totals).toMatchObject({ accrued: 100.3, previous: null, delta: null });
      previousRows.push(before);
      const failedRead = await accountingPayrollReport(reader, current);
      expect(failedRead).toMatchObject({ bankPaid: 80.03, totals: { accrued: 100.3, paid: null, previous: null } });
    } finally { vi.unstubAllEnvs(); }
  });

  it.each(['2019-01', '2025-10', current])('определяет премии по ссылкам за %s, включая архивные виды', async month => {
    const archived = key(30);
    const { reader } = setup([
      payroll(month, [item(1, 100), item(2, 0.1, premiumType), item(3, -0.02, archived), item(4, 0.2, premiumType)]),
      payroll(month, [item(1, 45, key(55))], { Ref_Key: key(13), ПерваяПоловинаМесяца: true }),
    ]);
    const common = { archived: false, predefined: '', category: 'Прочее', operation: '', incomeCategory: '', incomeCode: null };
    const types = new Map([
      [salaryType, { ...common, title: 'Оплата по окладу' }],
      [premiumType, { ...common, title: 'Премия' }],
      [archived, { ...common, title: 'Премия', archived: true }],
    ]);
    const lookup = vi.spyOn(reader, 'payrollTypes').mockResolvedValue({ types, taxUnavailable: true });
    const report = await accountingPayrollReport(reader, month);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith([salaryType, premiumType, archived]);
    expect(report.totals).toMatchObject({ accrued: 100.28, bonus: 0.28 });
    expect(report.rows[0]?.bonus).toBe(0.28);
    expect(report.types.filter(t => t.classification === 'bonus' && t.origin === 'automatic')).toHaveLength(2);
    expect(report.types.find(t => t.archived)).toMatchObject({ title: 'Премия', amount: -0.02 });
    expect(report.warnings.join(' ')).toContain('Коды доходов НДФЛ');
    expect(JSON.stringify(report)).not.toMatch(/aaabbccc|1cfresh|Сотрудник_Key/);
    const code = report.types.find(t => t.lines === 2)!.code;
    const edited = await accountingPayrollReport(reader, month, new Map([[code, 'other']]));
    expect(edited.types.find(t => t.code === code)).toMatchObject({ origin: 'manual', manual: 'other' });
    expect(edited.totals.bonus).toBe(-0.02);
    expect((await accountingPayrollReport(reader, month)).totals.bonus).toBe(0.28);
  });

  it('при отказе 1С сохраняет ФОТ и не считает нулевую строку неподтверждённой премией', async () => {
    const { reader } = setup([payroll(current, [item(1, 0)])]);
    vi.spyOn(reader, 'payrollTypes').mockRejectedValue(new Error('private error'));
    const report = await accountingPayrollReport(reader, current);
    expect(report.totals).toMatchObject({ bonus: 0, accrued: 0 });
    expect(report.types[0]).toMatchObject({ origin: 'unknown', classification: null, manual: null });
    expect(report.warnings.join(' ')).toContain('Виды начислений 1С недоступны');
    expect(JSON.stringify(report)).not.toContain('private error');
  });

  it('исключает аванс, сверяет месяц регистрации и сравнивает с декабрем прошлого года', async () => {
    const { reader, calls } = setup([advance, regular]);
    const report = await accountingPayrollReport(reader, current);
    expect(report).toMatchObject({
      documents: { payroll: 1, bonus: 0 }, previousMonth: previous,
      totals: { accrued: 100.3, bonus: null, documentBonus: null, previous: 80, delta: 20.3 },
      rows: [{ employee: 'Тест', accrued: 100.3, previous: 80, delta: 20.3, bonus: null }],
    });
    expect(report.types).toHaveLength(2);
    expect(report.warnings.join(' ')).toContain('Авансовые');
    expect(JSON.stringify(report)).not.toMatch(/aaabbccc|1cfresh|Сотрудник_Key/);
    expect(calls.some(u => u.searchParams.get('$filter')?.includes("ПериодРегистрации lt datetime'2026-02-01"))).toBe(true);
    const labels = new Map(report.types.map(t => [t.code, t.lines === 2 ? 'bonus' as const : 'other' as const]));
    const tagged = await accountingPayrollReport(reader, current, labels);
    expect(tagged.totals).toMatchObject({ accrued: 100.3, bonus: 0.3 });
    expect(tagged.totals).toMatchObject({ salary: null, other: null });
    expect(tagged.rows[0]?.bonus).toBe(0.3);
    expect(tagged.types.find(t => t.classification === 'bonus')).toMatchObject({ lines: 2, amount: 0.3 });
    expect(tagged.types.every(t => /^[0-9a-f]{12}$/.test(t.code))).toBe(true);
  });

  it('не прибавляет шапку премии, зависимые начисления или повтор премии в зарплате', async () => {
    const withoutSalary = await accountingPayrollReport(setup([payroll(current, [])], [premium]).reader, current);
    expect(withoutSalary.totals).toMatchObject({ accrued: null, documentBonus: 17.76 });
    const separate = setup([payroll(current, [item(1, 100)])], [premium]);
    const unclassified = await accountingPayrollReport(separate.reader, current);
    expect(unclassified.totals).toMatchObject({ accrued: 117.76, documentBonus: 17.76, bonus: null });
    expect(unclassified.totals.cost).toBeNull();
    expect(unclassified.warnings.join(' ')).toContain('отдельной премии');
    const tagged = await accountingPayrollReport(separate.reader, current, new Map([[unclassified.types[0]!.code, 'other']]));
    expect(tagged.totals.bonus).toBe(17.76);
    const overlapping = await accountingPayrollReport(setup([regular], [premium]).reader, current);
    expect(overlapping.totals).toMatchObject({ accrued: null, bonus: null, documentBonus: 17.76, delta: null });
    expect(overlapping.rows[0]?.accrued).toBeNull();
    expect(overlapping.warnings.join(' ')).toContain('совпал');
  });

  it('отделяет пустой месяц и аванс от подтверждённого нуля', async () => {
    for (const docs of [[], [advance]]) {
      const report = await accountingPayrollReport(setup(docs).reader, current);
      expect(report.rows).toHaveLength(0);
      expect(report.totals).toMatchObject({ accrued: null, previous: 80, delta: null, bonus: null });
    }
    const zero = await accountingPayrollReport(setup([payroll(current, [item(1, 0)])]).reader, current);
    expect(zero.totals).toMatchObject({ accrued: 0, delta: -80 });
  });

  it('различает сотрудников, учитывает корректировки и строки договоров ровно один раз', async () => {
    const adjustment = payroll(current, [item(1, -3), item(2, 10, salaryType, key(9))], {
      Ref_Key: key(15), Начислено: 9, НачисленияПоДоговорам: [item(1, 2)],
    });
    const report = await accountingPayrollReport(setup([regular, adjustment]).reader, current);
    expect(report.totals.accrued).toBe(109.3);
    expect(report.types.find(t => t.kind === 'contract')?.amount).toBe(2);
    expect(report.rows.find(r => r.employee === 'Тест')?.accrued).toBe(99.3);
    expect(report.rows.find(r => r.employee !== 'Тест')).toMatchObject({ accrued: 10, previous: null, delta: null });
    expect(report.warnings.join(' ')).toContain('имён');
  });

  it('не скрывает текущую зарплату при недоступности прошлого месяца или справочника', async () => {
    const { reader } = setup([regular], [], false);
    vi.spyOn(reader, 'partyTitles').mockRejectedValueOnce(new Error('unavailable'));
    const report = await accountingPayrollReport(reader, current);
    expect(report.totals).toMatchObject({ accrued: 100.3, previous: null, delta: null });
    expect(report.rows[0]?.employee).toContain('Сотрудник №');
    expect(report.warnings.join(' ')).toContain('Сравнение недоступно');
  });

  it('отклоняет неполный, повторный, непроведённый документ или документ другого месяца', async () => {
    for (const bad of [[regular, regular], [before], [payroll(current, [item(1, 3), item(1, 2)])],
      [{ ...regular, Начислено: 0 }], [{ ...regular, Posted: false }], [{ ...regular, DeletionMark: true }]]) {
      await expect(accountingPayrollReport(setup(bad).reader, current)).rejects.toThrow();
    }
    await expect(accountingPayrollReport(setup([regular]).reader, '2026-13')).rejects.toThrow();
  });
});
