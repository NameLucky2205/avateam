// Групповые риски (включая лимит колонки) и сводка не сводятся к выборке задач.
import type { Viewer } from '../records.js';
import type { ReportFilter } from './report-slice.js';
import { executiveReport, managerReport, type ManagerRisk } from './reports.js';
import { finalizeExport, type ExportFileResult, type ExportFormat } from './dev-export.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';

const riskNames = {
  unestimated: 'Без оценки',
  overdue: 'Просрочено',
  stale: 'Без движения',
  wip: 'Взято больше предела',
};

export async function exportManagerRisks(
  boardId: number, kind: ManagerRisk['kind'], format: ExportFormat, viewer: Viewer, filter?: ReportFilter,
): Promise<ExportFileResult> {
  // Те же разрешения, расчёт и срез, что у отчёта, без ограничения первой страницей.
  const { risks } = filter ? await managerReport(boardId, viewer, filter) : await managerReport(boardId, viewer);
  const picked = risks.filter(risk => risk.kind === kind);
  const keyOf = taskKeyFormatter(await projectKeysOfRecords(
    picked.map(risk => risk.recordId).filter((id): id is number => id != null)));
  const rows = picked.map(risk => [
    risk.recordId == null ? '' : keyOf(risk.recordId), risk.title, riskNames[kind], risk.detail,
  ]);
  return finalizeExport([{ name: 'Риски', headers: ['Ключ', 'Задача или колонка', 'Риск', 'Описание'], rows }],
    format, `Риски доски ${boardId} — ${riskNames[kind]}`);
}

export async function exportExecutiveSummary(
  format: ExportFormat, viewer: Viewer, productsOnly = false, kind: 'internal' | 'external' | null = null,
): Promise<ExportFileResult> {
  // Прежний параметр productsOnly означает «только внутренние».
  const wanted = kind ?? (productsOnly ? 'internal' : null);
  const boards = await executiveReport(viewer);
  // Тип проекта — тот же отбор, что на экране: доски внутренних или внешних проектов.
  const rows = boards.filter(board => board.totalCards > 0 && (!wanted || board.projectKind === wanted)).map(board => [
    board.projectName ?? '', board.name, board.totalCards, board.doneCards, board.totalPoints, board.donePoints, board.endsOn,
  ]);
  return finalizeExport([{
    name: 'Идёт сейчас',
    headers: ['Проект', 'Доска', 'Задач', 'Выполнено', 'Очков', 'Сделано очков', 'Окончание'],
    rows,
  }], format, 'Идёт сейчас');
}
