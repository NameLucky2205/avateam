// Выгрузка отчёта: CSV для файла и HTML-таблица для письма.
//
// Чистые функции над готовым ReportResult — считает по-прежнему runReport, а
// здесь только раскладка. Поэтому и файл, и письмо показывают ровно те числа,
// что и экран: второго места, где отчёт «пересчитывается», не появляется.
import {
  evaluateNode,
  extractIdentifiersFromNode,
  formatNumber,
  parse,
  t,
  type FormulaEvalOptions,
  type FormulaNode,
  type FormulaScope,
} from '@avateam/shared';
import { toCsv } from './import-export.js';
import { CSV_DELIMITER } from './record-csv.js';
import type { ReportFormulaColumn, ReportPivot, ReportResult } from './reports.js';

/** Подписи осей: как называются строки и колонки в выгрузке. */
export interface ReportExportTitles {
  rowsTitle: string;
  /** Пусто у одномерного отчёта. */
  columnsTitle?: string;
}

const MAX_FORMULA_COLUMNS = 4;

interface ComputedFormulaColumn {
  name: string;
  values: (number | null)[];
}

function pivotRowScope(rowIndex: number, pivot: Readonly<ReportPivot>): FormulaScope {
  const row = pivot.rows[rowIndex];
  const scope: FormulaScope = {
    total: row?.total ?? null,
    grand: pivot.grandTotal,
  };
  pivot.columns.forEach((col, i) => {
    scope[`c${i + 1}`] = row?.values[i] ?? null;
    scope[`t${i + 1}`] = col.total;
  });
  return scope;
}

/** Вычислить пользовательские колонки сводной тем же безопасным движком, что и UI (#742). */
function evalExportFormulas(
  formulas: readonly ReportFormulaColumn[] | undefined,
  pivot: Readonly<ReportPivot> | undefined,
  timeZone?: string,
): ComputedFormulaColumn[] {
  if (!formulas?.length || !pivot) return [];
  const known = new Set(Object.keys(pivotRowScope(0, pivot)));
  // Фиксируем момент «сейчас» на всю выгрузку, чтобы TODAY()/NOW() были едиными во всех строках.
  const evalOpts: FormulaEvalOptions = { timeZone, now: new Date() };
  return formulas.slice(0, MAX_FORMULA_COLUMNS).map((f) => {
    const trimmed = f.expr.trim();
    if (!trimmed) return { name: f.name, values: [] };
    let ast: FormulaNode;
    try {
      ast = parse(trimmed);
    } catch {
      return { name: f.name, values: [] };
    }
    const refs = extractIdentifiersFromNode(ast);
    if (refs.some((r) => !known.has(r))) {
      return { name: f.name, values: [] };
    }
    const values = pivot.rows.map((_row, i) => {
      try {
        const v = evaluateNode(ast, pivotRowScope(i, pivot), evalOpts);
        return typeof v === 'number' && Number.isFinite(v) ? v : null;
      } catch {
        return null;
      }
    });
    return { name: f.name, values };
  });
}

/**
 * Пояснение об обрезке строк/колонок для CSV и письма (#543) — чтобы получатель
 * видел, что «Итого» посчитано по всем данным, а не только по выведенным группам.
 */
export function reportTruncationNotice(result: ReportResult): string | null {
  const pivot = result.pivot;
  if (pivot) {
    const parts: string[] = [];
    if (pivot.truncatedRows > 0) {
      parts.push(t('строк: показаны {v0} из {v1}', {
        v0: pivot.rows.length,
        v1: pivot.rows.length + pivot.truncatedRows,
      }));
    }
    if (pivot.truncatedColumns > 0) {
      parts.push(t('колонок: показаны {v0} из {v1}', {
        v0: pivot.columns.length,
        v1: pivot.columns.length + pivot.truncatedColumns,
      }));
    }
    if (parts.length === 0) return null;
    return t('{v0}. Итог посчитан по всем данным, а не только по показанным.', {
      v0: parts.join(', '),
    });
  }
  if (!result.truncated) return null;
  if (result.groupCount != null) {
    return t('{v0}. Итог посчитан по всем данным, а не только по показанным.', {
      v0: t('строк: показаны {v0} из {v1}', { v0: result.rows.length, v1: result.groupCount }),
    });
  }
  return t('Показана часть групп. Итог посчитан по всем данным, а не только по показанным.');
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
 * Таблица отчёта строками: сводная — матрица с итогами (и вычисляемыми колонками
 * перед «Итого», как на экране и в печати), одномерный — две колонки.
 * Используется и CSV, и письмом, поэтому раскладка одна.
 */
export function reportToRows(
  result: ReportResult,
  titles: ReportExportTitles,
  fmt: (v: number | null) => string,
  formulas?: readonly ReportFormulaColumn[],
  timeZone?: string,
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

  const computedFormulas = evalExportFormulas(formulas, pivot, timeZone);
  const header = [
    titles.rowsTitle,
    ...pivot.columns.map((c) => c.label),
    ...computedFormulas.map((f) => f.name),
    totalLabel,
  ];
  const body = pivot.rows.map((r, ri) => [
    r.label,
    ...r.values.map((v) => fmt(v)),
    ...computedFormulas.map((f) => fmt(f.values[ri] ?? null)),
    fmt(r.total),
  ]);
  const footer = [
    totalLabel,
    ...pivot.columns.map((c) => fmt(c.total)),
    ...computedFormulas.map(() => fmt(null)),
    fmt(pivot.grandTotal),
  ];
  return [header, ...body, footer];
}

/**
 * CSV отчёта. Разделитель «;» — тот же, что у выгрузки записей: с запятой
 * русский Excel складывал всю таблицу в одну колонку (GitLab #96). BOM ставит
 * сервер перед отправкой, а браузер — при сохранении файла (web csv-file.ts):
 * Response.text() ведущий BOM срезает.
 */
export function reportToCsv(
  result: ReportResult,
  titles: ReportExportTitles,
  formulas?: readonly ReportFormulaColumn[],
  timeZone?: string,
): string {
  const rows = reportToRows(result, titles, num, formulas, timeZone);
  const notice = reportTruncationNotice(result);
  if (notice) rows.push([notice]);
  return toCsv(rows, CSV_DELIMITER);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Письмо с отчётом: таблица инлайновыми стилями.
 *
 * Инлайн, а не <style>: почтовые клиенты вырезают head, и таблица приехала бы
 * без оформления. Метки приходят из данных пользователя, поэтому экранируются.
 */
export function reportToHtml(
  result: ReportResult,
  titles: ReportExportTitles,
  heading: string,
  formulas?: readonly ReportFormulaColumn[],
  timeZone?: string,
): string {
  const rows = reportToRows(result, titles, pretty, formulas, timeZone);
  const [header, ...rest] = rows;
  const footer = rest.pop();
  const notice = reportTruncationNotice(result);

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
  const noticeHtml = notice
    ? `\n  <p style="margin:10px 0 0;color:#8a5300;font-size:12px">${escapeHtml(notice)}</p>`
    : '';

  return `<div style="font:400 14px/1.5 system-ui,sans-serif;color:#1b2027">
  <p style="margin:0 0 4px"><strong>${escapeHtml(heading)}</strong></p>
  <p style="margin:0 0 12px;color:#5a6472;font-size:12px">${escapeHtml(result.metricLabel)}</p>
  <table style="border-collapse:collapse;min-width:320px">
    <thead><tr>${headHtml}</tr></thead>
    <tbody>${bodyHtml}${footHtml}</tbody>
  </table>${noticeHtml}
</div>`;
}

/** Текстовая версия письма — на случай клиента без HTML. */
export function reportToText(
  result: ReportResult,
  titles: ReportExportTitles,
  heading: string,
  formulas?: readonly ReportFormulaColumn[],
  timeZone?: string,
): string {
  const rows = reportToRows(result, titles, pretty, formulas, timeZone);
  const notice = reportTruncationNotice(result);
  return [
    heading,
    result.metricLabel,
    '',
    ...rows.map((r) => r.join('\t')),
    ...(notice ? ['', notice] : []),
  ].join('\n');
}
