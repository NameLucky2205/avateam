import { describe, it, expect } from 'vitest';
import {
  reportToRows,
  reportToCsv,
  reportToHtml,
  reportToText,
  reportTruncationNotice,
} from '../src/reports-export.js';
import type { ReportFormulaColumn, ReportResult } from '../src/reports.js';

/**
 * Выгрузка отчёта. Раскладка одна и для файла, и для письма — иначе появилось
 * бы второе место, где отчёт «пересчитывается», и цифры разъехались бы с
 * экраном. Числа при этом форматируются по-разному: в файл — машинно (Excel
 * не понимает разделители групп), в письмо — человеку.
 */
const pivot: ReportResult = {
  rows: [
    { label: 'x', value: 3, color: null },
    { label: 'y', value: 1, color: null },
  ],
  total: 4,
  metricLabel: 'Количество',
  pivot: {
    columns: [
      { key: 'а', label: 'а', color: null, total: 3 },
      { key: 'б', label: 'б', color: null, total: 1 },
    ],
    rows: [
      { key: 'x', label: 'x', color: null, values: [2, 1], total: 3 },
      { key: 'y', label: 'y', color: null, values: [1, null], total: 1 },
    ],
    grandTotal: 4,
    truncatedRows: 0,
    truncatedColumns: 0,
  },
};

const flat: ReportResult = {
  rows: [
    { label: 'Новая', value: 12, color: null },
    { label: 'В работе', value: 1234.567, color: null },
  ],
  total: 1246.567,
  metricLabel: 'Сумма: amount',
};

const titles = { rowsTitle: 'Статус', columnsTitle: 'Исполнитель' };
const id = (v: number | null): string => (v == null ? '' : String(v));

describe('раскладка выгрузки', () => {
  it('сводная: шапка, строки и подвал с итогами', () => {
    expect(reportToRows(pivot, titles, id)).toEqual([
      ['Статус', 'а', 'б', 'Итого'],
      ['x', '2', '1', '3'],
      ['y', '1', '', '1'],
      ['Итого', '3', '1', '4'],
    ]);
  });

  it('одномерный отчёт: две колонки и итог', () => {
    expect(reportToRows(flat, { rowsTitle: 'Статус' }, id)).toEqual([
      ['Статус', 'Сумма: amount'],
      ['Новая', '12'],
      ['В работе', '1234.567'],
      ['Итого', '1246.567'],
    ]);
  });
});

describe('CSV', () => {
  it('числа без разделителей групп, дробь через запятую — как ждёт русский Excel', () => {
    const csv = reportToCsv(flat, { rowsTitle: 'Статус' });
    expect(csv).toContain('1234,57');   // округление до сотых, запятая (GitLab #96)
    expect(csv).not.toContain('1234.57');
    expect(csv).not.toContain('1 234'); // неразрывный пробел сюда попасть не должен
  });

  it('колонки делит «;», как выгрузка записей (GitLab #96)', () => {
    const header = reportToCsv(flat, { rowsTitle: 'Статус' }).split('\r\n')[0];
    expect(header).toBe('Статус;Сумма: amount');
  });

  it('пустая ячейка остаётся пустой, а не нулём', () => {
    const csv = reportToCsv(pivot, titles);
    expect(csv.split('\r\n')[2]).toBe('y;1;;1');
  });

  it('точка с запятой и кавычка в метке экранируются, запятая — нет', () => {
    const tricky: ReportResult = {
      ...flat,
      rows: [
        { label: 'Иванов; И. "первый"', value: 1, color: null },
        { label: 'Петров, П.', value: 2, color: null },
      ],
      total: 3,
    };
    const lines = reportToCsv(tricky, { rowsTitle: 'Кто' }).split('\r\n');
    expect(lines[1]).toBe('"Иванов; И. ""первый""";1');
    expect(lines[2]).toBe('Петров, П.;2');
  });
});

describe('письмо', () => {
  it('таблица со стилями инлайн — почтовые клиенты вырезают head', () => {
    const html = reportToHtml(pivot, titles, 'Задачи по статусу');
    expect(html).toContain('<table style="border-collapse:collapse');
    expect(html).not.toContain('<style');
    expect(html).toContain('Задачи по статусу');
  });

  it('метки экранируются: они приходят из данных пользователя', () => {
    const evil: ReportResult = {
      ...flat,
      rows: [{ label: '<img src=x onerror=alert(1)>', value: 1, color: null }],
      total: 1,
    };
    const html = reportToHtml(evil, { rowsTitle: 'Кто' }, 'Отчёт');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('пустая ячейка показывается прочерком, а не пустотой', () => {
    expect(reportToHtml(pivot, titles, 'Отчёт')).toContain('—');
  });

  it('текстовая версия содержит заголовок, метрику и строки', () => {
    const text = reportToText(pivot, titles, 'Задачи');
    expect(text.split('\n')[0]).toBe('Задачи');
    expect(text).toContain('Количество');
    expect(text).toContain('x\t2\t1\t3');
  });
});

describe('#742 — вычисляемые колонки сводной (config.formulas) в CSV и письмах', () => {
  const formulas: ReportFormulaColumn[] = [
    { name: 'QA_CALC_X2', expr: 'total * 2' },
    { name: 'Доля %', expr: 'ROUND(total / grand * 100, 1)' },
  ];

  it('reportToRows и reportToCsv выводят вычисляемые колонки перед «Итого» как на экране и в печати', () => {
    expect(reportToRows(pivot, titles, id, formulas)).toEqual([
      ['Статус', 'а', 'б', 'QA_CALC_X2', 'Доля %', 'Итого'],
      ['x', '2', '1', '6', '75', '3'],
      ['y', '1', '', '2', '25', '1'],
      ['Итого', '3', '1', '', '', '4'],
    ]);

    const csvLines = reportToCsv(pivot, titles, formulas).split('\r\n');
    expect(csvLines).toEqual([
      'Статус;а;б;QA_CALC_X2;Доля %;Итого',
      'x;2;1;6;75;3',
      'y;1;;2;25;1',
      'Итого;3;1;;;4',
    ]);
  });

  it('reportToHtml и reportToText включают вычисляемые колонки и прочерк в подвале', () => {
    const html = reportToHtml(pivot, titles, 'Сводная', formulas);
    expect(html).toContain('QA_CALC_X2');
    expect(html).toContain('Доля %');
    expect(html).toContain('>6<');
    expect(html).toContain('>75<');

    const text = reportToText(pivot, titles, 'Сводная', formulas);
    expect(text).toContain('Статус\tа\tб\tQA_CALC_X2\tДоля %\tИтого');
    expect(text).toContain('x\t2\t1\t6\t75\t3');
    expect(text).toContain('Итого\t3\t1\t—\t—\t4');
  });

  it('ошибочная формула, деление на ноль и HTML в названии колонки обрабатываются безопасно', () => {
    const edgeFormulas: ReportFormulaColumn[] = [
      { name: '<b>Деление</b>', expr: 'total / 0' },
      { name: 'Неизвестная', expr: 'c99 + 1' },
    ];
    expect(reportToRows(pivot, titles, id, edgeFormulas)).toEqual([
      ['Статус', 'а', 'б', '<b>Деление</b>', 'Неизвестная', 'Итого'],
      ['x', '2', '1', '', '', '3'],
      ['y', '1', '', '', '', '1'],
      ['Итого', '3', '1', '', '', '4'],
    ]);
    const html = reportToHtml(pivot, titles, 'Сводная', edgeFormulas);
    expect(html).not.toContain('<b>Деление</b>');
    expect(html).toContain('&lt;b&gt;Деление&lt;/b&gt;');
  });

  it('нейтрализует CSV formula injection в метках и именах вычисляемых колонок, сохраняя отрицательные числа', () => {
    const dangerous: ReportResult = {
      ...pivot,
      pivot: {
        ...pivot.pivot!,
        rows: [
          { key: '=CMD|1', label: '=CMD|1', color: null, values: [-12.5, 1], total: -11.5 },
        ],
        grandTotal: -11.5,
      },
    };
    const csv = reportToCsv(dangerous, titles, [{ name: '+SUM(A1)', expr: 'c1' }]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe("Статус;а;б;'+SUM(A1);Итого");
    expect(lines[1]).toBe("'=CMD|1;-12,5;1;-12,5;-11,5");
  });
});

describe('#543 — явное предупреждение об усечении в CSV и письмах', () => {
  it('для усечённого плоского отчёта добавляет пояснение в CSV, HTML и текст письма', () => {
    const truncatedFlat: ReportResult = {
      ...flat,
      groupCount: 85,
      truncated: true,
    };
    const notice = reportTruncationNotice(truncatedFlat);
    expect(notice).toContain('2 из 85');
    expect(notice).toContain('Итог посчитан по всем данным');

    const csvLines = reportToCsv(truncatedFlat, { rowsTitle: 'Статус' }).split('\r\n');
    expect(csvLines[csvLines.length - 1]).toContain('2 из 85');

    const html = reportToHtml(truncatedFlat, { rowsTitle: 'Статус' }, 'Отчёт');
    expect(html).toContain('2 из 85');
    expect(html).toContain('Итог посчитан по всем данным');

    const text = reportToText(truncatedFlat, { rowsTitle: 'Статус' }, 'Отчёт');
    expect(text).toContain('2 из 85');
  });

  it('для усечённой сводной сообщает и про строки, и про колонки', () => {
    const truncatedPivot: ReportResult = {
      ...pivot,
      pivot: {
        ...pivot.pivot!,
        truncatedRows: 15,
        truncatedColumns: 8,
      },
    };
    const csv = reportToCsv(truncatedPivot, titles);
    expect(csv).toContain('строк: показаны 2 из 17');
    expect(csv).toContain('колонок: показаны 2 из 10');
    expect(reportToHtml(truncatedPivot, titles, 'Сводная')).toContain('колонок: показаны 2 из 10');
    expect(reportToText(truncatedPivot, titles, 'Сводная')).toContain('строк: показаны 2 из 17');
  });

  it('для неусечённого отчёта лишние строки/предупреждения не добавляются', () => {
    expect(reportTruncationNotice(flat)).toBeNull();
    expect(reportTruncationNotice(pivot)).toBeNull();
  });
});
