// «План денег»: план владельца по статьям ДДС рядом с фактом движения денег из
// 1С — в том же виде, что БДР (строки по статьям, месяцы, итоги), чтобы экран
// плана был один на оба отчёта. Выплаты — раздел expense, итог — чистый поток.
// Чистая функция: проверяется тестами без 1С и базы.

import type { BdrPlanCell, BdrReport, BdrRow, BdrTotals } from './bdr-model.js';
import type { MoneyReport } from './money-model.js';

const MONTHS = 12;
const round2 = (v: number) => Math.round(v * 100) / 100;
const zeros = () => Array.from({ length: MONTHS }, () => 0);

function totals(rows: readonly BdrRow[]): BdrTotals {
  const fact = zeros().map((_, i) => round2(rows.reduce((s, r) => s + (r.fact[i] ?? 0), 0)));
  const plan = zeros().map((_, i) => round2(rows.reduce((s, r) => s + (r.plan[i] ?? 0), 0)));
  return { fact, plan, factTotal: round2(fact.reduce((a, b) => a + b, 0)), planTotal: round2(plan.reduce((a, b) => a + b, 0)) };
}

function difference(a: BdrTotals, b: BdrTotals): BdrTotals {
  const fact = a.fact.map((v, i) => round2(v - (b.fact[i] ?? 0)));
  const plan = a.plan.map((v, i) => round2(v - (b.plan[i] ?? 0)));
  return { fact, plan, factTotal: round2(a.factTotal - b.factTotal), planTotal: round2(a.planTotal - b.planTotal) };
}

/** Строки без ссылки на статью — в конце раздела; остальные — по обороту, крупные сверху. */
function compareRows(a: BdrRow, b: BdrRow): number {
  if (!a.ref !== !b.ref) return a.ref ? -1 : 1;
  const weight = (r: BdrRow) => Math.abs(r.factTotal) + Math.abs(r.planTotal);
  return weight(b) - weight(a) || a.title.localeCompare(b.title, 'ru');
}

export interface MoneyPlanInput {
  year: number;
  /** Движение денег за 12 месяцев года по статьям; null — 1С не ответила. */
  money: MoneyReport | null;
  plan: readonly BdrPlanCell[];
  /** Почему нет факта, если money — null. */
  error?: string | null;
}

export function buildMoneyPlan(input: MoneyPlanInput): BdrReport {
  const rows = new Map<string, BdrRow>();
  const incomplete = new Set(input.money?.incompleteMonths);
  const key = (section: string, ref: string) => `${section}:${ref}`;
  for (const r of input.money?.rows ?? []) {
    if (r.section === 'transfer') continue;
    const section = r.section === 'income' ? 'income' : 'expense';
    const fact = zeros().map((_, i) => incomplete.has(input.money?.columns[i] ?? '') ? 0 : round2(r.byMonth[i] ?? 0));
    if (incomplete.size && fact.every((v) => v === 0)) continue;
    const ref = r.ref?.toLowerCase() ?? '';
    rows.set(key(section, ref), {
      section, ref, code: r.group ?? '', title: r.title,
      fact, plan: zeros().map(() => null), versions: zeros().map(() => null), factTotal: round2(fact.reduce((a, b) => a + b, 0)), planTotal: 0,
    });
  }
  for (const c of input.plan) {
    const k = key(c.section, c.articleRef.toLowerCase());
    const row = rows.get(k) ?? {
      section: c.section, ref: c.articleRef.toLowerCase(), code: '', title: c.articleTitle || 'Статья без названия',
      fact: zeros(), plan: zeros().map(() => null), versions: zeros().map(() => null), factTotal: 0, planTotal: 0,
    };
    const plan = row.plan.map((v, i) => (i === c.month - 1 ? c.amount : v));
    const versions = row.versions.map((v, i) => (i === c.month - 1 ? c.version ?? null : v));
    rows.set(k, { ...row, plan, versions, planTotal: round2(plan.reduce<number>((s, v) => s + (v ?? 0), 0)) });
  }
  const list = [...rows.values()];
  const income = list.filter((r) => r.section === 'income').sort(compareRows);
  const expense = list.filter((r) => r.section === 'expense').sort(compareRows);
  const incomeTotals = totals(income), expenseTotals = totals(expense);
  const factMonths = (input.money?.months ?? [])
    .filter((m) => m.startsWith(`${input.year}-`) && !incomplete.has(m)).map((m) => Number(m.slice(5, 7))).sort((a, b) => a - b);
  return {
    year: input.year, rows: [...income, ...expense],
    ...(incomplete.size ? { incompleteMonths: [...incomplete] } : {}),
    income: incomeTotals, expense: expenseTotals, profit: difference(incomeTotals, expenseTotals),
    factMonths, factAsOf: input.money?.asOf ?? null, factError: input.money?.error ?? input.error ?? null,
  };
}
