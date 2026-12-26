// Групповые риски (включая лимит колонки) и сводка не сводятся к выборке задач.
import { i18n, t } from '@avateam/shared';
import type { Viewer } from '../records.js';
import type { ReportFilter } from './report-slice.js';
import { executiveReport, managerReport, type ManagerRisk } from './reports.js';
import { finalizeExport, type ExportFileResult, type ExportFormat } from './dev-export.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';

const riskNames = {
  unestimated: i18n('Без оценки'),
  overdue: i18n('Просрочено'),
  stale: i18n('Без движения'),
  wip: i18n('Взято больше предела'),
};

export async function exportManagerRisks(
  boardId: number, kind: ManagerRisk['kind'], format: ExportFormat, viewer: Viewer, filter?: ReportFilter,
): Promise<ExportFileResult> {
  // Те же разрешения, расчёт и срез, что у отчёта, без ограничения первой страницей.
  const { risks } = filter ? await managerReport(boardId, viewer, filter) : await managerReport(boardId, viewer);
  const picked = risks.filter(risk => risk.kind === kind);
  const keyOf = taskKeyFormatter(await projectKeysOfRecords(
    picked.map(risk => risk.recordId).filter((id): id is number => id != null)));
  const riskLabel = t(riskNames[kind]);
  const rows = picked.map(risk => [
    risk.recordId == null ? '' : keyOf(risk.recordId), risk.title, riskLabel, risk.detail,
  ]);
  return finalizeExport(
    [{ name: t('Риски'), headers: [t('Ключ'), t('Задача или колонка'), t('Риск'), t('Описание')], rows }],
    format,
    t('Риски доски {boardId} — {risk}', { boardId, risk: riskLabel }),
  );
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
  const sheetTitle = t('Идёт сейчас');
  return finalizeExport([{
    name: sheetTitle,
    headers: [t('Проект'), t('Доска'), t('Задач'), t('Выполнено'), t('Очков'), t('Сделано очков'), t('Окончание')],
    rows,
  }], format, sheetTitle);
}
