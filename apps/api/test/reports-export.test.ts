import { describe, it, expect } from 'vitest';
import { reportToRows, reportToCsv, reportToHtml, reportToText } from '../src/reports-export.js';
import type { ReportResult } from '../src/reports.js';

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
