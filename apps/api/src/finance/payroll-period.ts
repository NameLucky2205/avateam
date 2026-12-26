import type { Charges } from './payroll-detail.js';
import { checked, plus, rubles } from './payroll-detail.js';

const key = /^(20\d\d|2100)-(0[1-9]|1[0-2])$/;
const index = (s: string) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5)) - 1;
const monthKey = (n: number) => Math.floor(n / 12) + '-' + String(n % 12 + 1).padStart(2, '0');

export function validPeriod(from: string, month: string) {
  return key.test(from) && key.test(month) && from <= month && index(month) - index(from) < 120;
}

export function periods(from: string, month: string) {
  if (!validPeriod(from, month)) throw new Error('Invalid 1C payroll period');
  const first = index(from);
  const count = index(month) - first + 1;
  return {
    current: Array.from({ length: count }, (_, n) => monthKey(first + n)),
    prior: Array.from({ length: count }, (_, n) => monthKey(first - count + n)),
  };
}

export type Employee = Charges & {
  accrued: number; salary: number; bonus: number; allowances: number;
  compensation: number; other: number; unknown: boolean; overlap: boolean; unnamed: boolean;
};

export function emptyRow(): Employee {
  return { accrued: 0, salary: 0, bonus: 0, allowances: 0, compensation: 0, other: 0, unknown: false, overlap: false,
    incomeTax: 0, withheld: 0, contributions: 0, unnamed: false };
}

export function addCharges(to: Employee, row: Charges) {
  for (const field of ['incomeTax', 'withheld', 'contributions'] as const) {
    to[field] = plus(to[field], row[field]);
  }
}

export function addEmployee(to: Employee, row: Employee) {
  addCharges(to, row);
  for (const field of ['accrued', 'salary', 'bonus', 'allowances', 'compensation', 'other'] as const) {
    to[field] = checked(to[field] + row[field]);
  }
  to.unknown ||= row.unknown;
  to.unnamed ||= row.unnamed;
  to.overlap ||= row.overlap;
}

export function employeeRow(people: Map<string, Employee>, key: string) {
  let row = people.get(key);
  if (!row) {
    row = emptyRow();
    people.set(key, row);
  }
  return row;
}

export function summarise(people: Map<string, Employee>) {
  const total = emptyRow();
  for (const row of people.values()) addEmployee(total, row);
  return total;
}

function cost(row: Employee | undefined) {
  if (!row || row.overlap) return null;
  return plus(row.accrued, row.contributions);
}

export function figures(row: Employee, complete: boolean, prev?: Employee, paid: number | null = null) {
  const verified = complete && !row.overlap;
  const breakdown = verified && !row.unknown && !row.unnamed;
  const previous = prev && !prev.overlap ? prev.accrued : null;
  const deductions = plus(row.incomeTax, row.withheld);
  return {
    accrued: verified ? rubles(row.accrued) : null,
    bonus: verified && !row.unknown ? rubles(row.bonus) : null,
    salary: breakdown ? rubles(row.salary) : null,
    allowances: breakdown ? rubles(row.allowances) : null,
    compensation: breakdown ? rubles(row.compensation) : null,
    other: breakdown ? rubles(row.other) : null,
    incomeTax: verified ? rubles(row.incomeTax) : null,
    withheld: verified ? rubles(row.withheld) : null,
    net: verified && deductions !== null ? rubles(checked(row.accrued - deductions)) : null,
    contributions: verified ? rubles(row.contributions) : null,
    cost: verified ? rubles(cost(row)) : null,
    paid: rubles(paid),
    previous: rubles(previous),
    previousBonus: previous !== null && prev && !prev.unknown ? rubles(prev.bonus) : null,
    previousCost: rubles(cost(prev)),
    delta: verified && previous !== null ? rubles(checked(row.accrued - previous)) : null,
  };
}
