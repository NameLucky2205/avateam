import { describe, expect, it } from 'vitest';
import type { OnecCatalogItem, OnecInvoiceDocument, OnecMoneyMovement } from '../integrations/onec.js';
import { buildCalendar, openStages, usualFlows, type CalendarInput } from './calendar-model.js';

const P = 'aaaaaaaa-0000-4000-8000-000000000001';
const doc = (o: Partial<OnecInvoiceDocument> & { ref: string }): OnecInvoiceDocument => ({
  kind: 'customer', number: '1', date: '2026-10-01', partyRef: P, dueDate: null, posted: true, deleted: false, total: 0, stages: [], ...o,
});

describe('payment stages of an open invoice', () => {
  it('pays the earliest stages first and keeps what is left', () => {
    const d = doc({ ref: 'a', stages: [{ date: '2026-10-15', amount: 60 }, { date: '2026-10-01', amount: 60 }] });
    expect(openStages(d, 80)).toEqual([{ due: '2026-10-01', amount: 20 }, { due: '2026-10-15', amount: 60 }]);
  });
  it('сохраняет копейки проведённого счёта на исходной дате каждого этапа', () => {
    const staged = doc({ ref: 'a', stages: [
      { date: '2027-01-31', amount: 100 }, { date: '2027-02-01', amount: 100 },
    ] });
    expect(openStages(staged, 100.01)).toEqual([{ due: '2027-01-31', amount: 0.01 }, { due: '2027-02-01', amount: 100 }]);
    expect(openStages(staged, 200.01)).toEqual([{ due: '2027-01-31', amount: 100 }, { due: '2027-02-01', amount: 100.01 }]);
    expect(openStages(staged, 100)).toEqual([{ due: '2027-02-01', amount: 100 }]);
    expect(openStages(staged, 0.49)).toEqual([]);
  });
  it('adds an unplanned remainder to the last stage, and falls back to «pay by» or the invoice date', () => {
    expect(openStages(doc({ ref: 'a', stages: [{ date: '2026-10-01', amount: 50 }] }), 70)).toEqual([{ due: '2026-10-01', amount: 70 }]);
    expect(openStages(doc({ ref: 'a', dueDate: '2026-10-20' }), 70)).toEqual([{ due: '2026-10-20', amount: 70 }]);
    expect(openStages(doc({ ref: 'a' }), 70)).toEqual([{ due: '2026-10-01', amount: 70 }]);
    expect(openStages(doc({ ref: 'a' }), 0.3)).toEqual([]);
  });
});

describe('usual flows from the last months of fact', () => {
  const SALARY = 'aaaaaaaa-0000-4000-8000-000000000011', MOVE = 'aaaaaaaa-0000-4000-8000-000000000012';
  const FACT = 'aaaaaaaa-0000-4000-8000-000000000013', PLAN = 'aaaaaaaa-0000-4000-8000-000000000014';
  const items = new Map<string, OnecCatalogItem>([
    [SALARY, { ref: SALARY, title: 'Зарплата', parentRef: null, isFolder: false, predefined: null }],
    [MOVE, { ref: MOVE, title: 'Перемещение денег', parentRef: null, isFolder: false, predefined: null }],
  ]);
  const scenarios: OnecCatalogItem[] = [
    { ref: FACT, title: 'Фактический', parentRef: null, isFolder: false, predefined: 'Фактический' },
    { ref: PLAN, title: 'План', parentRef: null, isFolder: false, predefined: null },
  ];
  const mv = (itemRef: string | null, outcome: number, scenarioRef: string | null = null, income = 0): OnecMoneyMovement => ({
    itemRef, place: { ref: null, kind: 'bank' }, party: { ref: null, catalog: null }, scenarioRef, income, outcome,
  });
  it('averages fact flows per week, without transfers and plans', () => {
    const months = ['2026-07', '2026-08', '2026-09'].map((key) => ({
      key, fetchedAt: '', movements: [
        mv(SALARY, 300), mv(MOVE, 999, null, 999), mv(SALARY, 5, PLAN), mv(null, key === '2026-09' ? 20 : 0, null, 460),
      ],
    }));
    // 920 выплат и 1380 поступлений за 92 дня — 70 и 105 в неделю.
    expect(usualFlows(months, items, scenarios)).toEqual({
      months: ['2026-07', '2026-08', '2026-09'],
      income: { weekly: 105, items: [{ title: 'Без статьи', weekly: 105 }] },
      outcome: { weekly: 70, items: [{ title: 'Зарплата', weekly: 68.48 }, { title: 'Без статьи', weekly: 1.52 }] },
    });
    expect(usualFlows([], items, scenarios)).toBeNull();
  });
});

describe('payment calendar', () => {
  const titles = new Map([[P, 'ООО Альфа']]);
  const invoices = [
    { doc: doc({ ref: 'in-now', number: '10', dueDate: '2026-10-30' }), rest: 100 },
    { doc: doc({ ref: 'out-next', kind: 'supplier', number: '20', stages: [{ date: '2026-11-03', amount: 30 }] }), rest: 30 },
    { doc: doc({ ref: 'in-late', number: '11', dueDate: '2026-10-01' }), rest: 50 },
    { doc: doc({ ref: 'out-old', kind: 'supplier', number: '21', date: '2025-01-01' }), rest: 10 },
    { doc: doc({ ref: 'in-later', number: '12', dueDate: '2026-12-01' }), rest: 5 },
    { doc: doc({ ref: 'deleted', deleted: true, dueDate: '2026-10-30' }), rest: 999 },
    { doc: doc({ ref: 'draft', posted: false, dueDate: '2026-10-30' }), rest: 999 },
  ];
  const usual = { months: ['2026-07', '2026-08', '2026-09'], income: { weekly: 140, items: [] }, outcome: { weekly: 70, items: [] } };

  it('splits planned payments into weeks from today, overdue and later, with balances at week end', () => {
    // 29.10.2026 — четверг: первая неделя — четыре дня, до воскресенья 01.11.
    const r = buildCalendar({ today: '2026-10-29', weeks: 2, asOf: null, opening: 1000, invoices, titles, usual, plan: null, advances: null, error: null });
    // Обычные обороты — сверх счетов: за 4 дня 80 поступлений покрыты счётом на 100, 40 выплат — нет.
    expect(r.weeks).toEqual([
      { from: '2026-10-29', to: '2026-11-01', income: 100, outcome: 0, usualIncome: 0, usualOutcome: 40, basis: 'usual', closing: 1100, closingWithUsual: 1060 },
      { from: '2026-11-02', to: '2026-11-08', income: 0, outcome: 30, usualIncome: 140, usualOutcome: 40, basis: 'usual', closing: 1070, closingWithUsual: 1130 },
    ]);
    expect(r.planMonths).toEqual([]);
    expect(r.overdue).toEqual({ income: [50, 0, 0, 0], outcome: [0, 0, 0, 10] });
    expect(r.later).toEqual({ income: 5, outcome: 0 });
    expect(r.undated).toBe(1);
    expect(r.items.map((i) => [i.ref, i.kind, i.due, i.amount, i.overdueDays, i.party, i.undated])).toEqual([
      ['out-old', 'outcome', '2025-01-01', 10, 666, 'ООО Альфа', true], ['in-late', 'income', '2026-10-01', 50, 28, 'ООО Альфа', false],
      ['in-now', 'income', '2026-10-30', 100, -1, 'ООО Альфа', false], ['out-next', 'outcome', '2026-11-03', 30, -5, 'ООО Альфа', false],
      ['in-later', 'income', '2026-12-01', 5, -33, 'ООО Альфа', false],
    ]);
    expect(r.prepaid).toBeNull();
  });

  it('shows how much of the expected money may already be paid as an unmatched advance, without subtracting it', () => {
    const advances = { income: new Map([[P, 60]]), outcome: new Map<string, number>() };
    const r = buildCalendar({ today: '2026-10-29', weeks: 2, asOf: null, opening: 1000, invoices, titles, usual: null, plan: null, advances, error: null });
    // В горизонте у Альфы ждём 100, аванс 60 — «возможно, уже оплачено» 60; просрочка и «позже» сюда не входят.
    expect(r.prepaid).toEqual({ income: 60, outcome: 0, parties: 1 });
    expect(r.items.filter((i) => i.prepaid).map((i) => i.ref)).toEqual(['in-late', 'in-now', 'in-later']);
    expect(r.weeks[0]?.closing).toBe(1100);
  });

  it('считает контрагента с двумя видами авансов один раз, не сворачивая суммы', () => {
    const advances = { income: new Map([[P, 60]]), outcome: new Map([[P, 10]]) };
    const r = buildCalendar({ today: '2026-10-29', weeks: 2, asOf: null, opening: 1000, invoices, titles, usual: null, plan: null, advances, error: null });
    expect(r.prepaid).toEqual({ income: 60, outcome: 10, parties: 1 });
    expect(r.weeks[1]?.closing).toBe(1070);
  });

  it('shows no balance when accounts were not read and no estimate without fact months', () => {
    const r = buildCalendar({
      today: '2026-10-29', weeks: 1, asOf: null, opening: null, invoices, titles,
      usual: null, plan: null, advances: null, error: 'Остатки денег из 1С не получены',
    });
    expect(r.weeks).toEqual([{
      from: '2026-10-29', to: '2026-11-01', income: 100, outcome: 0, usualIncome: 0, usualOutcome: 0, basis: null, closing: null, closingWithUsual: null,
    }]);
    expect(r.error).toBe('Остатки денег из 1С не получены');
  });

  it('takes the owner’s money plan for planned months and sections, the estimate elsewhere', () => {
    // Ноябрь: поступления по плану 3000 (100 в день), выплаты не планировали — по-прежнему оценка 70 в неделю.
    const plan = new Map([['2026-11', { income: 3000, outcome: null }], ['2027-05', { income: 1, outcome: 1 }]]);
    const r = buildCalendar({ today: '2026-10-29', weeks: 2, asOf: null, opening: 1000, invoices, titles, usual, plan, advances: null, error: null });
    // Первая неделя: 29–31.10 — оценка 3 × 20, 01.11 — план 100; счёт октября закрывает только оценку октября.
    expect(r.weeks.map((w) => [w.usualIncome, w.usualOutcome, w.basis])).toEqual([[100, 40, 'mixed'], [700, 40, 'mixed']]);
    expect(r.planMonths).toEqual(['2026-11']);
    // План поступлений 3000 больше обычного месяца (140 × 30 / 7 = 600) — предупреждения нет.
    expect(r.planWarnings).toEqual([]);
  });

  it.each([
    [28000, 0, 28000], [35000, 0, 35000], [5000, 3000, 25000], [0, 28000, 0],
  ])('месячный план, счёт %i и факт %i не дублируют друг друга', (rest, paid, end) => {
    for (const dueDate of ['2027-02-01', '2027-02-13', '2027-02-28']) {
      const r = buildCalendar({
        today: '2027-02-01', weeks: 4, asOf: null, opening: 0, titles, usual: null, advances: null, error: null,
        invoices: [{ doc: doc({ ref: 'a', dueDate }), rest }],
        actual: { income: paid, outcome: 0 },
        plan: new Map([['2027-02', { income: 28000, outcome: null }]]),
      });
      expect(r.weeks.at(-1)?.closingWithUsual).toBe(end);
      expect(r.weeks.at(-1)?.closing).toBe(rest);
    }
  });

  it('сверяет весь месяц, показывает долю остатка на экране и сохраняет копейки при смене горизонта', () => {
    const data: CalendarInput = {
      today: '2027-02-01', weeks: 1, asOf: null, opening: 0, titles, usual: null, advances: null, error: null,
      actual: { income: 3000, outcome: 20 },
      invoices: [
        { doc: doc({ ref: 'a', dueDate: '2027-02-27' }), rest: 5000 },
        { doc: doc({ ref: 'b', dueDate: '2027-02-02', kind: 'supplier' }), rest: 15 },
        { doc: doc({ ref: 'c', dueDate: '2027-01-30' }), rest: 500 },
      ],
      plan: new Map([['2027-02', { income: 28000.03, outcome: 0 }]]),
    };
    const short = buildCalendar(data);
    expect(short.planCoverage).toEqual([
      { month: '2027-02', side: 'income', planned: 28000.03, actual: 3000, open: 5000, remaining: 20000.03, included: 5000.01 },
      { month: '2027-02', side: 'outcome', planned: 0, actual: 20, open: 15, remaining: 0, included: 0 },
    ]);
    const full = buildCalendar({ ...data, weeks: 4 });
    expect(short.weeks[0]).toEqual(full.weeks[0]);
    expect(full.planCoverage[0]?.included).toBe(20000.03);
    expect(full.weeks.at(-1)?.closingWithUsual).toBe(24985.03);
  });

  it('при недоступном факте не добавляет текущий месячный план поверх счетов', () => {
    const r = buildCalendar({
      today: '2027-02-11', weeks: 4, asOf: null, opening: 100, invoices: [], titles, usual: null, advances: null,
      actual: null, plan: new Map([['2027-02', { income: 28000, outcome: null }]]), error: 'Нет данных за февраль',
    });
    expect(r.weeks.at(-1)?.closingWithUsual).toBe(100);
    expect(r.planCoverage[0]).toMatchObject({ actual: null, open: 0, remaining: null, included: null });
  });

  it('warns when a month plan is far below the usual month — likely not every item is planned', () => {
    const plan = new Map([['2026-11', { income: null, outcome: 50 }]]);
    const r = buildCalendar({ today: '2026-10-29', weeks: 2, asOf: null, opening: 1000, invoices, titles, usual, plan, advances: null, error: null });
    expect(r.planWarnings).toEqual([{ month: '2026-11', side: 'outcome', plan: 50, usual: 300 }]);
  });
});

describe('первый день кассового разрыва', () => {
  const input: CalendarInput = {
    today: '2027-02-01', weeks: 13, asOf: '2027-02-01T04:00:00Z', opening: 100,
    invoices: [], titles: new Map(), usual: null, advances: null, error: null,
    actual: { income: 0, outcome: 0 }, plan: new Map([['2027-02', { income: 28000, outcome: null }]]),
  };
  const supplier = (dueDate: string, rest: number) => ({
    doc: doc({ ref: 'out', kind: 'supplier', dueDate }), rest,
  });

  it('учитывает частичный остаток этапа при расчёте дня разрыва и месячного плана', () => {
    const r = buildCalendar({
      ...input, opening: 0.09, plan: new Map([['2027-02', { income: null, outcome: 100.1 }]]),
      invoices: [{ doc: doc({ ref: 'out', kind: 'supplier', stages: [
        { date: '2027-02-01', amount: 100 }, { date: '2027-02-08', amount: 100 },
      ] }), rest: 100.1 }],
    });
    expect(r.firstDeficit).toEqual({ day: '2027-02-01', opening: 0.09, income: 0, outcome: 0.1, amount: 0.01 });
    expect(r.weeks[0]).toMatchObject({ outcome: 0.1, closing: -0.01 });
    expect(r.planCoverage[0]).toMatchObject({ open: 100.1, remaining: 0 });
  });

  it('показывает первый день, даже если позже долг больше и к концу недели деньги вернулись', () => {
    const r = buildCalendar({ ...input, invoices: [
      { doc: doc({ ref: 'in', dueDate: '2027-02-05' }), rest: 28000 },
      supplier('2027-02-02', 9000.01),
      { doc: doc({ ref: 'more', kind: 'supplier', dueDate: '2027-02-03' }), rest: 10 },
    ] });
    expect(r.weeks[0]?.closing).toBe(19089.99);
    expect(r.firstDeficit).toEqual({ day: '2027-02-02', opening: 100, income: 0, outcome: 9000.01, amount: 8900.01 });
    expect(r.deficitUnavailable).toBeNull();
  });

  it('сводит все платежи дня до проверки и учитывает только неоплаченные части этапов', () => {
    const invoices = [
      { doc: doc({ ref: 'out', number: '1', kind: 'supplier', stages: [
        { date: '2027-02-01', amount: 500 }, { date: '2027-02-08', amount: 99.99 },
      ] }), rest: 249.99 },
      { doc: doc({ ref: 'in', number: '2', dueDate: '2027-02-01' }), rest: 50 },
      { doc: doc({ ref: 'in2', dueDate: '2027-02-08' }), rest: 99.98 },
    ];
    expect(buildCalendar({ ...input, invoices }).firstDeficit)
      .toEqual({ day: '2027-02-08', opening: 0, income: 99.98, outcome: 99.99, amount: 0.01 });
  });

  it('перенос срока сдвигает разрыв, даже когда план покрывает его целиком', () => {
    for (const day of ['2027-02-01', '2027-02-17']) {
      const r = buildCalendar({ ...input, invoices: [supplier(day, 9000)] });
      expect(r.firstDeficit).toMatchObject({ day, amount: 8900 });
      expect(r.weeks[3]).toMatchObject({ closing: -8900, closingWithUsual: 19100 });
    }
  });

  it('не назначает срок по дате счёта и не переносит дальние платежи в горизонт, но учитывает просроченные выплаты поставщикам на сегодня', () => {
    const r = buildCalendar({ ...input, invoices: [
      { doc: doc({ ref: 'unknown', date: input.today, kind: 'supplier' }), rest: 10000 },
      supplier('2027-05-03', 8000),
    ] });
    expect(r.firstDeficit).toBeNull();
    expect(r.deficitUnavailable).toBeNull();
    expect(buildCalendar({ ...input, invoices: [supplier('2027-05-02', 8000)] }).firstDeficit?.day).toBe('2027-05-02');
    // Просроченный счёт поставщика с указанным сроком подлежит оплате уже сегодня и даёт разрыв на today.
    expect(buildCalendar({ ...input, invoices: [supplier('2027-01-31', 9000)] }).firstDeficit)
      .toEqual({ day: input.today, opening: 100, income: 0, outcome: 9000, amount: 8900 });
  });

  it('не считает неизвестный остаток или неполный список счетов отсутствием дефицита', () => {
    const invoices = [supplier(input.today, 9000)];
    expect(buildCalendar({ ...input, invoices, opening: null })).toMatchObject({ firstDeficit: null, deficitUnavailable: 'opening' });
    expect(buildCalendar({ ...input, invoices, invoicesIncomplete: true })).toMatchObject({ firstDeficit: null, deficitUnavailable: 'invoices' });
    expect(buildCalendar({ ...input, invoices, opening: 0, plan: null, error: 'План недоступен' }).firstDeficit?.amount).toBe(9000);
  });

  it('при отрицательном остатке проверяет сегодняшний день даже без платежей', () => {
    expect(buildCalendar({ ...input, opening: -5 }).firstDeficit)
      .toEqual({ day: input.today, opening: -5, income: 0, outcome: 0, amount: 5 });
  });
});
