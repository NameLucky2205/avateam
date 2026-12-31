import { afterEach, describe, expect, it, vi } from 'vitest';
import * as shared from '@avateam/shared';
import { reportToCsv, reportToHtml, reportToText } from '../reports-export.js';
import type { ReportResult } from '../reports.js';

function makePivotResult(rowCount: number): ReportResult {
  const rows = Array.from({ length: rowCount }, (_, i) => ({
    key: `r${i}`,
    label: `Строка ${i + 1}`,
    color: null,
    values: [i + 1],
    total: i + 1,
  }));
  return {
    rows: rows.map((r) => ({ label: r.label, value: r.total, color: null, key: r.key })),
    total: rows.reduce((sum, r) => sum + r.total, 0),
    metricLabel: 'Количество',
    pivot: {
      columns: [{ key: 'c1', label: 'Колонка 1', color: null, total: rows.reduce((s, r) => s + r.total, 0) }],
      rows,
      grandTotal: rows.reduce((s, r) => s + r.total, 0),
      truncatedRows: 0,
      truncatedColumns: 0,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reports-export — pre-parse, timezone, and HTML escaping', () => {
  it('парсит формулу один раз на колонку (не на каждую строку pivot.rows)', () => {
    const parseSpy = vi.spyOn(shared, 'parse');
    const result = makePivotResult(25);

    const csv = reportToCsv(
      result,
      { rowsTitle: 'Статус', columnsTitle: 'Период' },
      [{ name: 'X2', expr: 'total * 2' }],
      'UTC',
    );

    expect(parseSpy).toHaveBeenCalledTimes(1);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Статус;Колонка 1;X2;Итого');
    expect(lines[1]).toBe('Строка 1;1;2;1');
    expect(lines[25]).toBe('Строка 25;25;50;25');
  });

  it('передаёт timeZone в TODAY() для reportToCsv / reportToHtml / reportToText и фиксирует now', () => {
    vi.useFakeTimers();
    // 2026-12-26 16:00 UTC = 2026-12-27 01:00 в Asia/Yakutsk (UTC+9)
    vi.setSystemTime(new Date('2026-12-26T16:00:00.000Z'));

    const result = makePivotResult(2);
    const formulas = [{ name: 'День', expr: 'DAY(TODAY())' }];

    const csvYkt = reportToCsv(result, { rowsTitle: 'Статус' }, formulas, 'Asia/Yakutsk');
    expect(csvYkt.split('\r\n')[1]).toBe('Строка 1;1;27;1');
    expect(csvYkt.split('\r\n')[2]).toBe('Строка 2;2;27;2');

    const csvUtc = reportToCsv(result, { rowsTitle: 'Статус' }, formulas, 'UTC');
    expect(csvUtc.split('\r\n')[1]).toBe('Строка 1;1;26;1');

    const htmlYkt = reportToHtml(result, { rowsTitle: 'Статус' }, 'Сводка', formulas, 'Asia/Yakutsk');
    expect(htmlYkt).toContain('>27<');

    const textYkt = reportToText(result, { rowsTitle: 'Статус' }, 'Сводка', formulas, 'Asia/Yakutsk');
    expect(textYkt).toContain('Строка 1\t1\t27\t1');
  });

  it('L1: escapeHtml экранирует одинарные кавычки (&#39;) вместе с остальными спецсимволами', () => {
    const result: ReportResult = {
      rows: [{ label: "O'Connor <script>&\"test\"", value: 1, color: null }],
      total: 1,
      metricLabel: "Metric 'x'",
    };

    const html = reportToHtml(result, { rowsTitle: "Col 'A'" }, "Report 'Main'");
    expect(html).toContain('Report &#39;Main&#39;');
    expect(html).toContain('Metric &#39;x&#39;');
    expect(html).toContain('Col &#39;A&#39;');
    expect(html).toContain('O&#39;Connor &lt;script&gt;&amp;&quot;test&quot;');
    expect(html).not.toContain('<script>');
  });
});
