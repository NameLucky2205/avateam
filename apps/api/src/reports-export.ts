// Выгрузка отчёта: CSV для файла и HTML-таблица для письма.
//
// Чистые функции над готовым ReportResult — считает по-прежнему runReport, а
// здесь только раскладка. Поэтому и файл, и письмо показывают ровно те числа,
// что и экран: второго места, где отчёт «пересчитывается», не появляется.
import { formatNumber, t } from '@avateam/shared';
import { toCsv } from './import-export.js';
import { CSV_DELIMITER } from './record-csv.js';
import type { ReportResult } from './reports.js';

/** Подписи осей: как называются строки и колонки в выгрузке. */
export interface ReportExportTitles {
  rowsTitle: string;
  /** Пусто у одномерного отчёта. */
  columnsTitle?: string;
}

/**
 * Число в текст для файла: без разделителей групп — иначе Excel не разберёт.
 * Дробь через запятую, как у выгрузки записей (record-csv.ts): русский Excel
 * читает «1234.57» как текст или дату (GitLab #96).
 */
function num(v: number | null): string {
  return v == null ? '' : String(Math.round(v * 100) / 100).replace('.', ',');
}

/** Число в текст для письма: человеку, с разделителями. */
function pretty(v: number | null): string {
  return v == null ? '—' : formatNumber(v, { maximumFractionDigits: 2 });
}

/**
 * Таблица отчёта строками: сводная — матрица с итогами, одномерный — две
 * колонки. Используется и CSV, и письмом, поэтому раскладка одна.
 */
export function reportToRows(
  result: ReportResult, titles: ReportExportTitles, fmt: (v: number | null) => string
): string[][] {
  const totalLabel = t('Итого');
  const pivot = result.pivot;
  if (!pivot) {
    return [
      [titles.rowsTitle, result.metricLabel],
      ...result.rows.map((r) => [r.label, fmt(r.value)]),
      [totalLabel, fmt(result.total)],
    ];
  }

  const header = [titles.rowsTitle, ...pivot.columns.map((c) => c.label), totalLabel];
  const body = pivot.rows.map((r) => [
    r.label,
    ...r.values.map((v) => fmt(v)),
    fmt(r.total),
  ]);
  const footer = [totalLabel, ...pivot.columns.map((c) => fmt(c.total)), fmt(pivot.grandTotal)];
  return [header, ...body, footer];
}

/**
 * CSV отчёта. Разделитель «;» — тот же, что у выгрузки записей: с запятой
 * русский Excel складывал всю таблицу в одну колонку (GitLab #96). BOM ставит
 * сервер перед отправкой, а браузер — при сохранении файла (web csv-file.ts):
 * Response.text() ведущий BOM срезает.
 */
export function reportToCsv(result: ReportResult, titles: ReportExportTitles): string {
  return toCsv(reportToRows(result, titles, num), CSV_DELIMITER);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Письмо с отчётом: таблица инлайновыми стилями.
 *
 * Инлайн, а не <style>: почтовые клиенты вырезают head, и таблица приехала бы
 * без оформления. Метки приходят из данных пользователя, поэтому экранируются.
 */
export function reportToHtml(
  result: ReportResult, titles: ReportExportTitles, heading: string
): string {
  const rows = reportToRows(result, titles, pretty);
  const [header, ...rest] = rows;
  const footer = rest.pop();

  const th = (s: string, align: string): string =>
    `<th style="padding:6px 10px;border-bottom:2px solid #d6dae0;text-align:${align};`
    + `font:600 12px/1.4 system-ui,sans-serif;color:#5a6472">${escapeHtml(s)}</th>`;
  const td = (s: string, align: string, bold = false): string =>
    `<td style="padding:6px 10px;border-bottom:1px solid #eceef1;text-align:${align};`
    + `font:${bold ? 600 : 400} 13px/1.4 system-ui,sans-serif;color:#1b2027">${escapeHtml(s)}</td>`;

  const headHtml = (header ?? []).map((c, i) => th(c, i === 0 ? 'left' : 'right')).join('');
  const bodyHtml = rest
    .map((r) => `<tr>${r.map((c, i) => td(c, i === 0 ? 'left' : 'right')).join('')}</tr>`)
    .join('');
  const footHtml = footer
    ? `<tr style="background:#f5f7f9">${footer.map((c, i) => td(c, i === 0 ? 'left' : 'right', true)).join('')}</tr>`
    : '';

  return `<div style="font:400 14px/1.5 system-ui,sans-serif;color:#1b2027">
  <p style="margin:0 0 4px"><strong>${escapeHtml(heading)}</strong></p>
  <p style="margin:0 0 12px;color:#5a6472;font-size:12px">${escapeHtml(result.metricLabel)}</p>
  <table style="border-collapse:collapse;min-width:320px">
    <thead><tr>${headHtml}</tr></thead>
    <tbody>${bodyHtml}${footHtml}</tbody>
  </table>
</div>`;
}

/** Текстовая версия письма — на случай клиента без HTML. */
export function reportToText(
  result: ReportResult, titles: ReportExportTitles, heading: string
): string {
  const rows = reportToRows(result, titles, pretty);
  return [heading, result.metricLabel, '', ...rows.map((r) => r.join('\t'))].join('\n');
}
