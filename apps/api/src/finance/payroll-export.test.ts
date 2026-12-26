import { DOMParser } from '@xmldom/xmldom';
import PizZip from 'pizzip';
import { describe, expect, it } from 'vitest';
import { payrollXlsx } from './payroll-export.js';
import type { PayrollReconciliation } from './payroll-reconciliation.js';

const amounts = {
  salary: 1000.12, allowances: 150.25, bonus: 80, compensation: 20.25, other: 0, accrued: 1250.62,
  incomeTax: 162, withheld: 45.11, net: 1043.51, paid: null, contributions: 320, cost: 1570.62,
  previous: 1300, delta: -49.38, previousBonus: 75, previousCost: 1700,
};
const report = {
  source: 'accounting' as const, asOf: '2026-05-01T10:30:00Z',
  from: '2026-03', month: '2026-04', previousFrom: '2026-01', previousMonth: '2026-02',
  documents: { payroll: 2, bonus: 1 }, bankPaid: 932.27,
  rows: [{ id: 'hidden-employee-id', employee: '=1+2', ...amounts }],
  totals: { ...amounts, documentBonus: 30 },
  trend: [
    { month: '2026-03', accrued: 500.22, bonus: 50, cost: 640.22 },
    { month: '2026-04', accrued: 750.4, bonus: 30, cost: 930.4 },
  ],
  types: [{ title: 'Премия & доплата', kind: 'payroll' as const, classification: null, amount: 50, lines: 1, code: 'hidden-type-code' }],
  warnings: ['Требуется сверка начислений.'],
};

const reconciliation: PayrollReconciliation = {
  through: '2026-04-30', bankTotal: 932.27, matched: 900.25, unallocated: 32.02,
  documents: 3, matchedDocuments: 2, statementDocuments: 1, statements: 2,
  direct: 100.25, byStatement: 800, employerOwes: 143.26, employeeOwes: 50,
  rows: [
    {
      id: 'hidden-person-id', employee: '=1+2', net: 1043.51, opening: 0, credit: 1250.62,
      debit: 1107.36, closing: 143.26, direct: 100.25, byStatement: 800, paid: 900.25,
      payments: [
        { date: '2026-03-10', kind: 'direct', amount: 100.25, statements: 0 },
        { date: '2026-04-08', kind: 'statement', amount: 800, statements: 2 },
      ],
    },
    {
      id: 'hidden-person-id-2', employee: 'Сотрудник без движения', net: null, opening: -50, credit: 0,
      debit: 0, closing: -50, direct: 0, byStatement: 0, paid: 0, payments: [],
    },
  ],
};

function workbook(input: Parameters<typeof payrollXlsx>[0]) {
  const zip = new PizZip(payrollXlsx(input));
  const xml = (part: string) => new DOMParser().parseFromString(zip.file(part)!.asText(), 'application/xml');
  const sheets = Array.from(xml('xl/workbook.xml').getElementsByTagName('sheet'));
  const book = new Map<string, Record<string, string | number>>();
  sheets.forEach((sheet, index) => {
    const doc = xml(`xl/worksheets/sheet${index + 1}.xml`);
    expect(doc.getElementsByTagName('f').length).toBe(0);
    const cells: Record<string, string | number> = {};
    for (const cell of Array.from(doc.getElementsByTagName('c'))) {
      const text = cell.textContent ?? '';
      cells[cell.getAttribute('r')!] = cell.getAttribute('t') === 'n' ? Number(text) : text;
    }
    book.set(sheet.getAttribute('name')!, cells);
  });
  return book;
}

describe('Выгрузка зарплаты в XLSX', () => {
  it('раскрывает сверку по людям и списаниям без повторного учёта выплат по карточкам', () => {
    const book = workbook({ ...report, reconciliation });
    expect(book.size).toBe(7);
    const summary = book.get('Сводка')!;
    expect(summary).toMatchObject({
      B12: '—', B13: 932.27, B14: '2026-04-30', B15: 900.25, B16: 100.25, B17: 800, B18: 32.02,
      B19: 3, B20: 2, B21: 1, B22: 2, B23: 143.26, B24: 50,
    });
    expect(JSON.stringify(summary)).not.toContain('Общие реестры не распределены');
    expect(book.get('Сотрудники')?.K2).toBe('—');
    const people = book.get('Сверка')!;
    expect(people).toMatchObject({
      A2: 1, B2: "'=1+2", C2: 1043.51, D2: 100.25, E2: 800, F2: 900.25,
      G2: 0, H2: 1250.62, I2: 1107.36, J2: 143.26,
      A3: 2, B3: 'Сотрудник без движения', F3: 0, G3: -50, J3: -50,
    });
    expect(people.C3).toBeUndefined();
    expect(book.get('Выплаты')).toMatchObject({
      A2: 1, B2: "'=1+2", C2: '2026-03-10', D2: 'Прямой перевод', E2: 100.25, F2: 0,
      A3: 1, B3: "'=1+2", C3: '2026-04-08', D3: 'По ведомости', E3: 800, F3: 2,
    });
    expect(book.get('Выплаты')?.A4).toBeUndefined();
    expect(JSON.stringify([...book.values()])).not.toContain('hidden-');
  });

  it('оставляет непроверенные итоги пустыми и не создаёт листов без сверки', () => {
    const partial = { ...reconciliation, employerOwes: null, employeeOwes: null,
      rows: reconciliation.rows.map(row => ({ ...row, closing: null })) };
    const book = workbook({ ...report, reconciliation: partial });
    expect(book.get('Сводка')?.B23).toBeUndefined();
    expect(book.get('Сводка')?.B24).toBeUndefined();
    expect(book.get('Сверка')?.J2).toBeUndefined();
    expect(book.get('Сверка')?.F2).toBe(900.25);
    const noBank = workbook({ ...report, reconciliation: { ...partial, bankTotal: null, matched: null } });
    for (const cell of ['B19', 'B20', 'B21', 'B22']) expect(noBank.get('Сводка')?.[cell]).toBeUndefined();
    const fallback = workbook({ ...report, reconciliation: null });
    expect(fallback.size).toBe(5);
    expect(fallback.has('Сверка')).toBe(false);
    expect(fallback.has('Выплаты')).toBe(false);
  });

  it('сохраняет числовую разбивку в рублях, различает ноль, расчёт, прямые выплаты и списания банка', () => {
    const book = workbook(report);
    const staff = book.get('Сотрудники')!;
    expect(staff).toMatchObject({
      B2: 1000.12, C2: 150.25, D2: 80, E2: 20.25, F2: 0, G2: 1250.62, H2: 162,
      I2: 45.11, J2: 1043.51, L2: 320, M2: 1570.62, A3: 'Итого', G3: 1250.62,
    });
    expect(staff).toMatchObject({ K1: 'Прямые выплаты, ₽', K2: '—', K3: '—' });
    const summary = book.get('Сводка')!;
    expect(summary).toMatchObject({
      B4: '1С:Бухгалтерия', B5: report.asOf, B10: 30, B11: 1043.51,
      B12: '—', B13: 932.27, C13: expect.stringContaining('включая общие реестры'),
      B14: expect.stringContaining('нельзя определить долг'), B16: report.warnings[0],
    });
  });

  it('показывает только сопоставленные переводы сотруднику, не подставляя общую сумму списаний', () => {
    const book = workbook({
      ...report, rows: [{ ...amounts, employee: 'Сотрудник №1', paid: 125.25 }],
      totals: { ...report.totals, paid: 125.25 },
    });
    expect(book.get('Сотрудники')).toMatchObject({ K2: 125.25, K3: 125.25 });
    expect(book.get('Сводка')).toMatchObject({ B12: 125.25, B13: 932.27 });
  });

  it('показывает оба интервала, помесячные суммы и не пересчитывает неизвестный итог по видимым строкам', () => {
    const book = workbook({ ...report, totals: { ...report.totals, previousBonus: null } });
    const comparison = book.get('Сравнение')!;
    expect(comparison).toMatchObject({
      B1: expect.stringContaining('2026-03 – 2026-04'), C1: expect.stringContaining('2026-01 – 2026-02'),
      B2: 1250.62, C2: 1300, D2: -49.38, E2: 80, F2: 75, G2: 1570.62, H2: 1700, A3: 'Итого',
    });
    expect(comparison.F3).toBeUndefined();
    expect(book.get('По месяцам')).toMatchObject({
      A2: '2026-03', B2: 500.22, C2: 50, D2: 640.22, A3: '2026-04', B3: 750.4, C3: 30, D3: 930.4,
    });
  });

  it('экранирует текст, исключает внутренние ключи и явно отмечает неопределённые виды', () => {
    const book = workbook(report);
    expect(book.get('Сотрудники')?.A2).toBe("'=1+2");
    expect(book.get('Виды начислений')).toMatchObject({ A2: 'Премия & доплата', B2: 1, C2: 50, D2: 'Требует сверки' });
    expect(JSON.stringify([...book.values()])).not.toContain('hidden-');
  });
});
