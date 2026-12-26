import type { ReportRow } from '../api';

/** То же, что DrillRequest таблицы (ReportGrid.vue): ключи групп и подпись диалога. */
export interface ChartDrillRequest {
  rowKey: string | null;
  colKey: string | null;
  title: string;
}

/**
 * Провал в записи по клику на столбец, сектор, точку или строку легенды.
 *
 * У элементов графика был курсор-рука, а клик ничего не делал: график не
 * объявлял событий, хотя под таблицей сводной провал уже работал (GitLab #95).
 * Группа без значения (пустой ключ) не открывается: сервер ищет по равенству
 * метки, и диалог показал бы пустой список вместо записей без поля.
 */
export function chartDrillRequest(row: ReportRow, rowsTitle: string): ChartDrillRequest | null {
  if (row.key == null || row.key === '') return null;
  const label = row.label.trim() || '—';
  return { rowKey: row.key, colKey: null, title: rowsTitle ? `${rowsTitle}: ${label}` : label };
}
