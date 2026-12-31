import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bdrArticles, bdrFact, resetBdrCache } from './bdr-fact.js';
import type { BdrArticle } from './bdr-model.js';
import type { OnecReader, OnecPeriod } from '../integrations/onec.js';

// «Реальное время» БДР: 1С спрашиваем при открытии отчёта, текущий месяц живёт
// в кэше 5 минут, прошлые — час; «Обновить из 1С» сбрасывает кэш года, но в 1С
// идёт не чаще раза в 30 секунд. Сбой месяца не роняет отчёт. Факт — проводки
// управленческого учёта; не прочитались — регистр «Доходы и расходы» с пометкой.

const today = { year: 2026, month: 3 };
const ACC = 1;
const REVENUE = 'aaaaaaaa-0000-4000-8000-000000000001';
const CUSTOMERS = 'aaaaaaaa-0000-4000-8000-000000000002';
const PRODUCTION = 'aaaaaaaa-0000-4000-8000-000000000003';
const PAYROLL = 'aaaaaaaa-0000-4000-8000-000000000004';
const account = (ref: string, code: string, title: string): [string, BdrArticle] => [ref, { ref, code, title, parentRef: null }];
const chart = new Map<string, BdrArticle>([
  account(REVENUE, '90.01', 'Выручка'), account(CUSTOMERS, '62', 'Покупатели'),
  account(PRODUCTION, '20', 'Основное производство'), account(PAYROLL, '70', 'Зарплата'),
]);
const monthOf = (p: OnecPeriod) => p.from.getUTCMonth() + 1;

const FACT_SCENARIO = 'aaaaaaaa-0000-4000-8000-000000000020';
const PLAN_SCENARIO = 'aaaaaaaa-0000-4000-8000-000000000021';

function fakeReader(failPostings: number[] = [], failTurnovers: number[] = [], emptyPostings: number[] = [], failScenarios = false, noFactScenario = false) {
  const managementPostings = vi.fn(async (p: OnecPeriod) => {
    if (failPostings.includes(monthOf(p))) throw new Error('1C returned HTTP 400 (AccountingRegister_Управленческий_RecordType)');
    if (emptyPostings.includes(monthOf(p))) return [];
    return [
      { dr: CUSTOMERS, cr: REVENUE, scenario: null, amount: monthOf(p) * 100 },
      { dr: PRODUCTION, cr: PAYROLL, scenario: FACT_SCENARIO, amount: monthOf(p) * 40 },
      // План на тот же месяц: в факт не входит.
      { dr: PRODUCTION, cr: PAYROLL, scenario: PLAN_SCENARIO, amount: 999 },
    ];
  });
  const planningScenarios = vi.fn(async () => {
    if (failScenarios) throw new Error('1C returned HTTP 403 (Catalog_СценарииПланирования)');
    const plan = { ref: PLAN_SCENARIO, title: 'Бюджет 2026', parentRef: null, isFolder: false, predefined: null };
    return noFactScenario ? [plan] : [
      { ref: FACT_SCENARIO, title: 'Фактический', parentRef: null, isFolder: false, predefined: 'Фактический' }, plan,
    ];
  });
  const incomeExpenseTurnovers = vi.fn(async (p: OnecPeriod) => {
    if (failTurnovers.includes(monthOf(p))) throw new Error('1C returned HTTP 503 (x)');
    return [{ accountRef: REVENUE, income: monthOf(p) * 10, expense: 0 }];
  });
  const managementAccounts = vi.fn(async () => [
    { ref: REVENUE, code: '90.01', title: 'Выручка', parentRef: null, deleted: false },
  ]);
  const reader = { managementPostings, incomeExpenseTurnovers, managementAccounts, planningScenarios } as unknown as OnecReader;
  return { reader, managementPostings, incomeExpenseTurnovers, managementAccounts, planningScenarios };
}

beforeEach(() => resetBdrCache());

describe('факт БДР из 1С', () => {
  it('факт — из проводок по плану счетов: выручка и зарплата на 20; «Доходы и расходы» не спрашиваем', async () => {
    const f = fakeReader();
    const r = await bdrFact(ACC, 2026, today, chart, { readerFor: () => f.reader, now: () => 0 });
    expect(r.months.map((m) => [m.month, m.rows])).toEqual([1, 2, 3].map((m) => [m, [
      { accountRef: REVENUE, income: m * 100, expense: 0 },
      { accountRef: PRODUCTION, income: 0, expense: m * 40 },
    ]]));
    expect(r.error).toBeNull();
    expect(f.incomeExpenseTurnovers).not.toHaveBeenCalled();
  });

  it('плановые проводки в факт не входят', async () => {
    const f = fakeReader();
    const r = await bdrFact(ACC, 2026, today, chart, { readerFor: () => f.reader, now: () => 0 });
    expect(r.months[0]?.rows).toContainEqual({ accountRef: PRODUCTION, income: 0, expense: 40 });
    expect(r.error).toBeNull();
  });

  it('без справочника сценариев остаются только проводки без сценария, есть предупреждение, месяц живёт 5 минут', async () => {
    const f = fakeReader([], [], [], true);
    const run = (t: number) => bdrFact(ACC, 2026, today, chart, { readerFor: () => f.reader, now: () => t });
    const r = await run(0);
    expect(r.months[0]?.rows).toEqual([
      { accountRef: REVENUE, income: 100, expense: 0 },
    ]);
    expect(r.error).toBe('Проводки 1С со сценарием исключены из факта — нет справочника сценариев или в нём нет «Фактического»: '
      + '01.2026, 02.2026, 03.2026');
    await run(60_000);
    expect([f.planningScenarios.mock.calls.length, f.managementPostings.mock.calls.length]).toEqual([1, 3]);
    await run(6 * 60_000);
    expect([f.planningScenarios.mock.calls.length, f.managementPostings.mock.calls.length]).toEqual([2, 6]);
  });

  it('при отсутствии «Фактического» план не попадает в затраты', async () => {
    const f = fakeReader([], [], [], false, true);
    const r = await bdrFact(ACC, 2026, today, chart, { readerFor: () => f.reader, now: () => 0 });
    expect(r.months[0]?.rows).toEqual([{ accountRef: REVENUE, income: 100, expense: 0 }]);
    expect(r.error).toContain('Проводки 1С со сценарием исключены из факта');
  });

  it('прошедший месяц без единой проводки — сбой публикации: факт из «Доходов и расходов»; текущий — просто пуст', async () => {
    const f = fakeReader([], [], [2, 3]);
    const r = await bdrFact(ACC, 2026, today, chart, { readerFor: () => f.reader, now: () => 0 });
    expect(r.months.map((m) => m.rows)).toEqual([
      [{ accountRef: REVENUE, income: 100, expense: 0 }, { accountRef: PRODUCTION, income: 0, expense: 40 }],
      [{ accountRef: REVENUE, income: 20, expense: 0 }],
      [],
    ]);
    expect(r.error).toBe('Затраты на счетах 20, 25, 26 до закрытия месяца не учтены — проводки 1С не прочитаны: '
      + '02.2026: 1С не вернула ни одной проводки за месяц');
  });

  it('план счетов без счетов выручки не годится для разбора проводок', async () => {
    const f = fakeReader();
    const costsOnly = new Map([account(PRODUCTION, '20', 'Основное производство')]);
    const r = await bdrFact(ACC, 2026, { year: 2026, month: 1 }, costsOnly, { readerFor: () => f.reader, now: () => 0 });
    expect(r.error).toContain('01.2026: в плане счетов 1С нет счетов выручки 90.01, 91.01');
    expect(f.managementPostings).not.toHaveBeenCalled();
  });

  it('спрашивает только наступившие месяцы и не ходит в 1С за будущим годом', async () => {
    const f = fakeReader();
    expect((await bdrFact(ACC, 2027, today, chart, { readerFor: () => f.reader })).months).toEqual([]);
    expect(f.managementPostings).not.toHaveBeenCalled();
  });

  it('проводки не прочитались — месяц из «Доходов и расходов», и отчёт говорит, что затраты 20, 25, 26 не учтены', async () => {
    const f = fakeReader([2]);
    const opts = { readerFor: () => f.reader, now: () => 0 };
    const r = await bdrFact(ACC, 2026, today, chart, opts);
    expect(r.months.map((m) => m.rows[0]?.income)).toEqual([100, 20, 300]);
    const warning = 'Затраты на счетах 20, 25, 26 до закрытия месяца не учтены — проводки 1С не прочитаны: '
      + '02.2026: 1C returned HTTP 400 (AccountingRegister_Управленческий_RecordType)';
    expect(r.error).toBe(warning);
    expect((await bdrFact(ACC, 2026, today, chart, opts)).error).toBe(warning);
    expect(f.managementPostings).toHaveBeenCalledTimes(3);
  });

  it('без плана счетов проводки не разобрать: факт из «Доходов и расходов», проводки не запрашиваются', async () => {
    const f = fakeReader();
    const r = await bdrFact(ACC, 2026, { year: 2026, month: 1 }, new Map(), { readerFor: () => f.reader, now: () => 0 });
    expect(r.months[0]?.rows).toEqual([{ accountRef: REVENUE, income: 10, expense: 0 }]);
    expect(r.error).toBe('Затраты на счетах 20, 25, 26 до закрытия месяца не учтены — проводки 1С не прочитаны: '
      + '01.2026: план счетов 1С не получен');
    expect(f.managementPostings).not.toHaveBeenCalled();
  });

  it('текущий месяц обновляется через 5 минут, прошлые — держатся час', async () => {
    const f = fakeReader();
    let t = 0;
    const opts = { readerFor: () => f.reader, now: () => t };
    await bdrFact(ACC, 2026, today, chart, opts);
    t = 6 * 60_000;
    await bdrFact(ACC, 2026, today, chart, opts);
    expect(f.managementPostings).toHaveBeenCalledTimes(4);
    t = 61 * 60_000;
    await bdrFact(ACC, 2026, today, chart, opts);
    expect(f.managementPostings).toHaveBeenCalledTimes(7);
  });

  it('«Обновить из 1С» сбрасывает год, но не чаще раза в 30 секунд', async () => {
    const f = fakeReader();
    let t = 100_000;
    const opts = { readerFor: () => f.reader, now: () => t };
    await bdrFact(ACC, 2026, today, chart, opts);
    await bdrFact(ACC, 2026, today, chart, { ...opts, fresh: true });
    expect(f.managementPostings).toHaveBeenCalledTimes(6);
    t += 10_000;
    await bdrFact(ACC, 2026, today, chart, { ...opts, fresh: true });
    expect(f.managementPostings).toHaveBeenCalledTimes(6);
  });

  it('сбой месяца: остальные месяцы на месте, ошибка названа по месяцу', async () => {
    const f = fakeReader([2], [2]);
    const r = await bdrFact(ACC, 2026, today, chart, { readerFor: () => f.reader, now: () => 0 });
    expect(r.months.map((m) => m.month)).toEqual([1, 3]);
    expect(r.error).toBe('Не получены месяцы из 1С — 02.2026: 1C returned HTTP 503 (x)');
  });

  it('без подключения к 1С отчёт не падает, а говорит по-русски без дублирования (C2C-03)', async () => {
    const r = await bdrFact(ACC, 2026, today, chart, { readerFor: () => { throw new Error('1C connection is not assigned to this account'); } });
    expect(r).toEqual({ months: [], error: 'Подключение к 1С не настроено' });
    const ru = await bdrFact(ACC, 2026, today, chart, { readerFor: () => { throw new Error('Подключение к 1С не настроено'); } });
    expect(ru).toEqual({ months: [], error: 'Подключение к 1С не настроено' });
  });

  it('статьи плана счетов кэшируются на час и помнят родителя', async () => {
    const f = fakeReader();
    let t = 0;
    const opts = { readerFor: () => f.reader, now: () => t };
    expect((await bdrArticles(ACC, opts)).get(REVENUE))
      .toEqual({ ref: REVENUE, code: '90.01', title: 'Выручка', parentRef: null, deleted: false });
    t = 30 * 60_000;
    await bdrArticles(ACC, opts);
    expect(f.managementAccounts).toHaveBeenCalledTimes(1);
    t = 61 * 60_000;
    await bdrArticles(ACC, opts);
    expect(f.managementAccounts).toHaveBeenCalledTimes(2);
  });

  it('«Обновить из 1С» (fresh: true) сбрасывает кэш плана счетов и подхватывает новый субсчёт (#577)', async () => {
    const NEW_SUB = 'aaaaaaaa-0000-4000-8000-000000000099';
    let hasNewSub = false;
    const managementAccounts = vi.fn(async () => [
      { ref: REVENUE, code: '90.01', title: 'Выручка', parentRef: null, deleted: false },
      { ref: PRODUCTION, code: '20', title: 'Основное производство', parentRef: null, deleted: false },
      ...(hasNewSub ? [{ ref: NEW_SUB, code: '26.05', title: 'Новый расходный субсчёт', parentRef: null, deleted: false }] : []),
    ]);
    const managementPostings = vi.fn(async () => [
      { dr: CUSTOMERS, cr: REVENUE, scenario: null, amount: 1000 },
      ...(hasNewSub ? [{ dr: NEW_SUB, cr: PAYROLL, scenario: null, amount: 250 }] : []),
    ]);
    const planningScenarios = vi.fn(async () => [
      { ref: FACT_SCENARIO, title: 'Фактический', parentRef: null, isFolder: false, predefined: 'Фактический' },
    ]);
    const incomeExpenseTurnovers = vi.fn(async () => []);
    const reader = { managementAccounts, managementPostings, planningScenarios, incomeExpenseTurnovers } as unknown as OnecReader;
    let t = 100_000;
    const opts = { readerFor: () => reader, now: () => t };

    // Первое чтение кэширует план счетов без NEW_SUB.
    const chart1 = await bdrArticles(ACC, opts);
    expect(chart1.has(NEW_SUB)).toBe(false);
    await bdrFact(ACC, 2026, { year: 2026, month: 1 }, chart1, opts);

    // В 1С добавляют новый субсчёт и проводку по нему; через 5 с жмут «Обновить из 1С».
    hasNewSub = true;
    t += 5_000;
    const chart2 = await bdrArticles(ACC, { ...opts, fresh: true });
    expect(chart2.get(NEW_SUB)).toMatchObject({ code: '26.05', title: 'Новый расходный субсчёт' });
    expect(managementAccounts).toHaveBeenCalledTimes(2);

    const fact2 = await bdrFact(ACC, 2026, { year: 2026, month: 1 }, chart2, { ...opts, fresh: true });
    expect(fact2.months[0]?.rows).toContainEqual({ accountRef: NEW_SUB, income: 0, expense: 250 });

    // Повторное чтение списка статей сразу после refresh берёт уже обновлённый кэш без лишнего запроса в 1С.
    const chart3 = await bdrArticles(ACC, opts);
    expect(chart3.has(NEW_SUB)).toBe(true);
    expect(managementAccounts).toHaveBeenCalledTimes(2);

    // Повторный fresh в пределах 30 с троттлится; через 30 с снова обновляет план счетов.
    t += 10_000;
    await bdrArticles(ACC, { ...opts, fresh: true });
    expect(managementAccounts).toHaveBeenCalledTimes(2);
    t += 25_000;
    await bdrArticles(ACC, { ...opts, fresh: true });
    expect(managementAccounts).toHaveBeenCalledTimes(3);
  });

  it('прямой вызов bdrFact(..., { fresh: true }) сбрасывает устаревший кэш плана счетов (#577)', async () => {
    const f = fakeReader();
    let t = 0;
    const opts = { readerFor: () => f.reader, now: () => t };
    await bdrArticles(ACC, opts);
    expect(f.managementAccounts).toHaveBeenCalledTimes(1);

    t = 40_000;
    await bdrFact(ACC, 2026, { year: 2026, month: 1 }, chart, { ...opts, fresh: true });
    await bdrArticles(ACC, opts);
    expect(f.managementAccounts).toHaveBeenCalledTimes(2);
  });
});
