// Платёжный календарь из 1С:УНФ («Финансы»): неоплаченные счета покупателям —
// поступления, счета поставщиков — выплаты; по датам оплаты и неделям вперёд,
// с остатком на счетах на конец недели. Просроченное — отдельно: его ждут, но
// не знают когда, и в прогноз оно не входит. Здесь только сборка — без 1С.
//
// В 1С план неполный: счетов поставщиков на будущее почти нет, зарплаты и
// налогов в календаре нет вовсе, а счета покупателям выставляют по факту
// работ — через месяц их ещё нет. Поэтому второй остаток — «с обычными
// оборотами»: поступления и выплаты недели не меньше средних по факту за три
// прошлых месяца. Оценка симметрична: одни обычные расходы без обычной
// выручки уводили бы прогноз в минус там, где счета просто ещё не выставлены.

import { t } from '@avateam/shared';
import type { OnecCatalogItem, OnecInvoiceDocument } from '../integrations/onec.js';
import { addAt, addDays, ageIndex, daysBetween, mondayOf, round2, zeroAges } from './age.js';
import { factFilter, isTransferItem, type MoneyMonth } from './money-model.js';

export interface CalendarItem {
  ref: string;
  /** income — ждём от покупателя, outcome — платим поставщику. */
  kind: 'income' | 'outcome';
  number: string;
  /** Дата счёта. */
  date: string;
  partyRef: string | null;
  party: string;
  /** Плановая дата этапа оплаты; у счёта без этапов — «оплатить до» или дата счёта. */
  due: string;
  amount: number;
  /** Дней просрочки; ноль и меньше — срок ещё не наступил. */
  overdueDays: number;
  /** Срока в счёте нет: ни этапов, ни «оплатить до» — взята дата счёта. */
  undated: boolean;
  /** У контрагента аванс без зачёта: возможно, оплата уже пришла, но не привязана к счёту. */
  prepaid: boolean;
  /** Карточка контрагента в ERP (если сопоставлена). */
  counterpartyId?: number | null;
  /** Сделка или договор в ERP, к которому привязан счёт (если сопоставлен). */
  caseId?: number | null;
}
export interface CalendarWeek {
  from: string;
  to: string;
  income: number;
  outcome: number;
  /** Поступления и выплаты сверх счетов недели — по плану владельца, а где его нет — оценка по факту прошлых месяцев. */
  usualIncome: number;
  usualOutcome: number;
  /** Откуда эти суммы: план, оценка, то и другое (неделя на стыке месяцев) или ничего. */
  basis: 'plan' | 'usual' | 'mixed' | null;
  /** Остаток на конец недели по счетам и с прогнозом. null при неполных счетах или начальном остатке. */
  closing: number | null;
  closingWithUsual: number | null;
}
/** Средний оборот за неделю по факту — всего и по крупным статьям. */
export interface UsualSide { weekly: number; items: Array<{ title: string; weekly: number }> }
export interface UsualFlows { months: string[]; income: UsualSide; outcome: UsualSide }
interface PlanCoverage {
  month: string;
  side: CalendarItem['kind'];
  planned: number;
  actual: number | null;
  open: number | null;
  remaining: number | null;
  /** Часть остатка месяца, вошедшая в выбранные недели. */
  included: number | null;
}
export interface CalendarReport {
  today: string;
  asOf: string | null;
  /** Остаток на счетах сейчас; null — не прочитан. */
  opening: number | null;
  weeks: CalendarWeek[];
  /** Первая нехватка на конец дня по счетам с указанным сроком. amount — сколько не хватает. */
  firstDeficit: { day: string; opening: number; income: number; outcome: number; amount: number } | null;
  /** Отличает неполные исходные данные от отсутствия разрыва. */
  deficitUnavailable: 'opening' | 'invoices' | null;
  /** Сроки после последней недели прогноза. */
  later: { income: number; outcome: number };
  /** Просрочено — по давности: до 30 дней, 31–90, 91–365, старше года. */
  overdue: { income: number[]; outcome: number[] };
  /** null — факт прошлых месяцев не прочитан, оценки нет. */
  usual: UsualFlows | null;
  /** Месяцы горизонта, на которые есть план по деньгам, ГГГГ-ММ. */
  planMonths: string[];
  planCoverage: PlanCoverage[];
  invoicesIncomplete: boolean;
  /**
   * План месяца заметно меньше обычного оборота — похоже, спланированы не все
   * статьи: план всё равно главный, но владелец должен это видеть.
   */
  planWarnings: Array<{ month: string; side: 'income' | 'outcome'; plan: number; usual: number }>;
  /**
   * Сколько из ожидаемого в горизонте прогноза приходится на контрагентов с
   * авансом без зачёта — не больше самого аванса. В остатке это не вычтено:
   * аванс мог быть и за другой счёт. null — расчёты не прочитаны.
   */
  prepaid: { income: number; outcome: number; parties: number } | null;
  items: CalendarItem[];
  /** Счета без этапов и без «оплатить до»: срок — дата самого счёта. */
  undated: number;
  error: string | null;
}
export interface CalendarInput {
  today: string;
  weeks: number;
  asOf: string | null;
  opening: number | null;
  invoices: ReadonlyArray<{ doc: OnecInvoiceDocument; rest: number }>;
  /** Ошибка чтения счетов отдельно от ошибок плана, оборотов и расчётов. */
  invoicesIncomplete?: boolean;
  titles: ReadonlyMap<string, string>;
  usual: UsualFlows | null;
  /**
   * План по деньгам: «ГГГГ-ММ» → поступления и выплаты за месяц; null у раздела —
   * его на этот месяц не планировали, тогда — оценка. null целиком — план не прочитан.
   */
  /** Состоявшиеся платежи текущего месяца. null — факт получить не удалось. */
  actual?: { income: number; outcome: number } | null;
  plan: ReadonlyMap<string, { income: number | null; outcome: number | null }> | null;
  /** Авансы без зачёта по контрагенту, положительным числом: покупатели заплатили вперёд, мы — поставщикам. null — не прочитаны. */
  advances: { income: ReadonlyMap<string, number>; outcome: ReadonlyMap<string, number> } | null;
  error: string | null;
}

/** Меньше полрубля — округления 1С, а не долг по счёту. */
const MIN_REST = 0.5;
const USUAL_ITEMS = 6;

/**
 * Что осталось оплатить по этапам: оплата гасит ранние этапы первыми. Если не
 * оплачено больше, чем расписано по этапам, разница — в последний этап; без
 * этапов срок — «оплатить до» или дата счёта.
 */
export function openStages(doc: OnecInvoiceDocument, rest: number): Array<{ due: string; amount: number }> {
  if (rest < MIN_REST) return [];
  const stages = doc.stages.filter((s) => s.amount > 0).sort((a, b) => a.date.localeCompare(b.date));
  if (stages.length === 0) return [{ due: doc.dueDate ?? doc.date, amount: round2(rest) }];
  // Порог округления применяется к счёту целиком. Даже копейка отдельного
  // этапа может поменять первый день кассового разрыва. Остаток раскладываем
  // с конца в копейках, поскольку оплата гасит ранние этапы первыми.
  let left = Math.round(rest * 100);
  const out: Array<{ due: string; amount: number }> = [];
  for (let i = stages.length - 1; i >= 0 && left > 0; i--) {
    const stage = stages[i]!;
    const cents = Math.min(left, Math.round(stage.amount * 100));
    if (cents > 0) out.push({ due: stage.date, amount: cents / 100 });
    left -= cents;
  }
  const last = out[0];
  if (last && left > 0) last.amount = round2(last.amount + left / 100);
  return out.reverse();
}

const daysInMonth = (key: string) => {
  const [y = 0, m = 0] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Средний оборот за неделю по статьям: крупные — по названию, остальное — «Прочее». */
function sideOf(byTitle: ReadonlyMap<string, number>, weeks: number): UsualSide {
  const list = [...byTitle].map(([title, v]) => ({ title, weekly: v / weeks })).sort((a, b) => b.weekly - a.weekly);
  const rest = list.slice(USUAL_ITEMS).reduce((s, x) => s + x.weekly, 0);
  return {
    weekly: round2(list.reduce((s, x) => s + x.weekly, 0)),
    items: [...list.slice(0, USUAL_ITEMS), ...(rest > 0 ? [{ title: t('Прочее'), weekly: rest }] : [])]
      .map((x) => ({ title: x.title, weekly: round2(x.weekly) })),
  };
}

/** Средние поступления и выплаты за неделю по факту прочитанных месяцев: без переводов между своими счетами и без плана. */
export function usualFlows(
  months: readonly MoneyMonth[], items: ReadonlyMap<string, OnecCatalogItem>, scenarios: readonly OnecCatalogItem[],
): UsualFlows | null {
  if (months.length === 0) return null;
  const isFact = factFilter(scenarios);
  const income = new Map<string, number>(), outcome = new Map<string, number>();
  for (const mv of months.flatMap((m) => m.movements)) {
    const item = mv.itemRef ? items.get(mv.itemRef) : undefined;
    if (!isFact(mv.scenarioRef) || isTransferItem(item)) continue;
    const title = item?.title ?? t('Без статьи');
    if (mv.income) income.set(title, (income.get(title) ?? 0) + mv.income);
    if (mv.outcome) outcome.set(title, (outcome.get(title) ?? 0) + mv.outcome);
  }
  const weeks = months.reduce((s, m) => s + daysInMonth(m.key), 0) / 7;
  return { months: months.map((m) => m.key), income: sideOf(income, weeks), outcome: sideOf(outcome, weeks) };
}

function itemsOf(input: CalendarInput): CalendarItem[] {
  return input.invoices
    .filter(({ doc }) => doc.posted && !doc.deleted)
    .flatMap(({ doc, rest }) => openStages(doc, rest).map((s): CalendarItem => {
      const kind = doc.kind === 'customer' ? 'income' : 'outcome';
      return {
        ref: doc.ref, kind, number: doc.number, date: doc.date,
        partyRef: doc.partyRef, party: (doc.partyRef && input.titles.get(doc.partyRef)) || t('Контрагент не указан'),
        due: s.due, amount: s.amount, overdueDays: daysBetween(s.due, input.today), undated: isUndated(doc),
        prepaid: !!doc.partyRef && (input.advances?.[kind].get(doc.partyRef) ?? 0) >= MIN_REST,
      };
    }))
    .sort((a, b) => a.due.localeCompare(b.due) || a.number.localeCompare(b.number));
}

const isUndated = (doc: OnecInvoiceDocument) => doc.dueDate === null && !doc.stages.some((s) => s.amount > 0);

/** Ожидаемое в горизонте у контрагентов с авансом — по каждому не больше его аванса. */
function prepaidOf(input: CalendarInput, inHorizon: readonly CalendarItem[]): CalendarReport['prepaid'] {
  if (!input.advances) return null;
  const out = { income: 0, outcome: 0 };
  const parties = new Set<string>();
  for (const kind of ['income', 'outcome'] as const) {
    const byParty = new Map<string, number>();
    for (const i of inHorizon) if (i.kind === kind && i.prepaid && i.partyRef) byParty.set(i.partyRef, (byParty.get(i.partyRef) ?? 0) + i.amount);
    for (const [ref, amount] of byParty) {
      out[kind] += Math.min(amount, input.advances[kind].get(ref) ?? 0);
      parties.add(ref);
    }
  }
  return { income: round2(out.income), outcome: round2(out.outcome), parties: parties.size };
}

const sum = (items: readonly CalendarItem[], kind: CalendarItem['kind']) =>
  round2(items.filter((i) => i.kind === kind).reduce((s, i) => s + i.amount, 0));

/** Считаем нарастающим итогом в копейках, чтобы недели в сумме давали остаток месяца. */
function planThrough(remaining: number, start: string, end: string, day: string): number {
  const days = daysBetween(start, end) + 1;
  const count = daysBetween(start, day > end ? end : day) + 1;
  return Math.round(Math.round(remaining * 100) * count / days) / 100;
}

/** У открытых счетов нет статьи ДДС. Сверяем каждое направление за весь месяц, включая дни за горизонтом. */
function coverageOf(input: CalendarInput, items: readonly CalendarItem[], months: string[], horizon: string): PlanCoverage[] {
  const rows: PlanCoverage[] = [];
  for (const month of months) {
    const current = month === input.today.slice(0, 7);
    const start = current ? input.today : month + '-01';
    const end = month + '-' + daysInMonth(month);
    const due = items.filter((i) => i.due >= start && i.due <= end);
    for (const side of ['income', 'outcome'] as const) {
      const planned = input.plan?.get(month)?.[side];
      if (planned == null) continue;
      const actual = current ? (input.actual ? round2(input.actual[side]) : null) : 0;
      const open = input.invoicesIncomplete ? null : sum(due, side);
      const remaining = actual === null || open === null ? null : Math.max(0, round2(planned - actual - open));
      const included = remaining === null ? null : planThrough(remaining, start, end, horizon);
      rows.push({ month, side, planned, actual, open, remaining, included });
    }
  }
  return rows;
}

function expectedOf(input: CalendarInput, items: readonly CalendarItem[], coverage: PlanCoverage[], from: string, to: string) {
  if (input.invoicesIncomplete) return { income: 0, outcome: 0, basis: null };
  const out = { income: 0, outcome: 0, plan: 0, usual: 0 };
  for (const side of ['income', 'outcome'] as const) {
    let typical = 0, covered = 0;
    for (let first = from; first <= to;) {
      const month = first.slice(0, 7);
      const end = month + '-' + daysInMonth(month);
      const last = end < to ? end : to;
      const row = coverage.find((r) => r.month === month && r.side === side);
      if (row) {
        if (row.remaining !== null) {
          const start = month === input.today.slice(0, 7) ? input.today : month + '-01';
          out[side] += planThrough(row.remaining, start, end, last) - planThrough(row.remaining, start, end, addDays(first, -1));
          out.plan++;
        }
      } else if (input.usual) {
        typical += input.usual[side].weekly * (daysBetween(first, last) + 1) / 7;
        covered += sum(items.filter((i) => i.due >= first && i.due <= last), side);
        out.usual++;
      }
      first = addDays(last, 1);
    }
    out[side] += Math.max(0, typical - covered);
  }
  const basis = out.plan && out.usual ? 'mixed' : out.plan ? 'plan' : out.usual ? 'usual' : null;
  return { income: round2(out.income), outcome: round2(out.outcome), basis } as const;
}

/** План меньше половины обычного месяца — предупреждаем. */
const PLAN_SHORT = 0.5;

function planWarningsOf(input: CalendarInput, months: readonly string[]): CalendarReport['planWarnings'] {
  if (!input.plan || !input.usual) return [];
  const usual = input.usual;
  return months.flatMap((month) => (['income', 'outcome'] as const).flatMap((side) => {
    const planned = input.plan?.get(month)?.[side] ?? null;
    const typical = round2((usual[side].weekly * daysInMonth(month)) / 7);
    return planned !== null && planned < typical * PLAN_SHORT ? [{ month, side, plan: round2(planned), usual: typical }] : [];
  }));
}

/** Недели с сегодняшнего дня: первая — до воскресенья, дальше — с понедельника по воскресенье. */
function weeksOf(input: CalendarInput, items: readonly CalendarItem[], coverage: PlanCoverage[]): CalendarWeek[] {
  const monday = mondayOf(input.today);
  let closing = input.invoicesIncomplete ? null : input.opening;
  let withUsual = closing;
  return Array.from({ length: input.weeks }, (_, i) => {
    const from = i === 0 ? input.today : addDays(monday, 7 * i), to = addDays(monday, 7 * i + 6);
    const inWeek = items.filter((x) => x.due >= from && x.due <= to);
    const income = sum(inWeek, 'income'), outcome = sum(inWeek, 'outcome');
    const expected = expectedOf(input, items, coverage, from, to);
    const { income: usualIncome, outcome: usualOutcome } = expected;
    closing = closing === null ? null : round2(closing + income - outcome);
    withUsual = withUsual === null ? null : round2(withUsual + income + usualIncome - outcome - usualOutcome);
    return { from, to, income, outcome, usualIncome, usualOutcome, basis: expected.basis, closing, closingWithUsual: withUsual };
  });
}

/** Сроки уже отсортированы. Начинаем с сегодняшнего дня на случай отрицательного
 * остатка или просроченных обязательств к оплате поставщикам (overdueOutcome).
 * Внутри дня порядок неизвестен, поэтому сначала сводим все суммы в копейках. */
function deficitOf(
  input: CalendarInput,
  inHorizon: readonly CalendarItem[],
  overdueOutcome: readonly CalendarItem[] = [],
): Pick<CalendarReport, 'firstDeficit' | 'deficitUnavailable'> {
  if (input.opening === null) return { firstDeficit: null, deficitUnavailable: 'opening' };
  if (input.invoicesIncomplete) return { firstDeficit: null, deficitUnavailable: 'invoices' };
  const days = new Map([[input.today, { income: 0, outcome: 0 }]]);
  for (const item of overdueOutcome) {
    if (item.undated || item.kind !== 'outcome') continue;
    days.get(input.today)!.outcome += Math.round(item.amount * 100);
  }
  for (const item of inHorizon) {
    if (item.undated) continue;
    const totals = days.get(item.due) ?? { income: 0, outcome: 0 };
    totals[item.kind] += Math.round(item.amount * 100);
    days.set(item.due, totals);
  }
  let opening = Math.round(input.opening * 100);
  for (const [day, { income, outcome }] of days) {
    const closing = opening + income - outcome;
    if (closing < 0) return {
      firstDeficit: { day, opening: opening / 100, income: income / 100, outcome: outcome / 100, amount: -closing / 100 },
      deficitUnavailable: null,
    };
    opening = closing;
  }
  return { firstDeficit: null, deficitUnavailable: null };
}

export function buildCalendar(input: CalendarInput): CalendarReport {
  const items = itemsOf(input);
  const horizon = input.weeks ? addDays(mondayOf(input.today), 7 * input.weeks - 1) : input.today;
  const planMonths = [...(input.plan?.keys() ?? [])].filter((m) => m >= input.today.slice(0, 7) && m <= horizon.slice(0, 7)).sort();
  const planCoverage = coverageOf(input, items, planMonths, horizon);
  const weeks = weeksOf(input, items, planCoverage);
  const overdue = { income: zeroAges(), outcome: zeroAges() };
  for (const i of items) if (i.overdueDays > 0) addAt(overdue[i.kind], ageIndex(i.overdueDays), i.amount);
  const later = items.filter((i) => i.due > horizon);
  const overdueOutcome = items.filter((i) => i.kind === 'outcome' && i.due < input.today && !i.undated);
  const inHorizon = items.filter((i) => i.due >= input.today && i.due <= horizon);
  const undated = input.invoices.filter(({ doc, rest }) => doc.posted && !doc.deleted && rest >= MIN_REST && isUndated(doc)).length;
  return {
    today: input.today, asOf: input.asOf, opening: input.opening, weeks, ...deficitOf(input, inHorizon, overdueOutcome),
    later: { income: sum(later, 'income'), outcome: sum(later, 'outcome') },
    overdue: { income: overdue.income.map(round2), outcome: overdue.outcome.map(round2) },
    usual: input.usual, planMonths, planCoverage, invoicesIncomplete: !!input.invoicesIncomplete,
    planWarnings: planWarningsOf(input, planMonths),
    prepaid: prepaidOf(input, inHorizon), items, undated, error: input.error,
  };
}
