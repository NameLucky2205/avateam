// Релизы продукта: состав из нескольких проектов и доли готовности (GitLab #386).
// Все числа сервер считает по задачам, доступным тому, кто спрашивает.
import { req } from '../http';
import type { ReleaseCloseDecisionsSnapshot } from './boards';

export interface ReleaseHead {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  /** ГГГГ-ММ-ДД — дата окончания доски релиза. */
  endsOn: string | null;
  closedAt: string | null;
  productId: number;
  productName: string;
}
export interface ReleaseShare {
  /** null — задачи, проект которых вам не виден или не указан. */
  projectId: number | null;
  projectName: string | null;
  total: number;
  closed: number;
  percent: number;
}
export interface ProductRelease extends ReleaseHead {
  total: number;
  closed: number;
  percent: number;
  /** Сколько открытых видимых задач релиза сейчас ждут проверки QA (GitLab #429). */
  unverifiedCount?: number;
  projects: ReleaseShare[];
}
/** Черновик → планируется → в работе → выпущен; в архиве — доску убрали, не выпустив релиз. */
export type ReleaseState = 'draft' | 'planned' | 'active' | 'released' | 'archived';
export interface ReleaseMissing { key: 'why' | 'audience' | 'success' | 'version' | 'due' | 'owner' | 'product'; text: string }
/** Доступных вам задач: на старте, добавлено и ушло после него. */
export interface ReleaseChanges { planned: number; added: number; removed: number }
/** Прогноз по темпу продукта за 12 недель: p50 — дата, p85 — «почти наверняка». Даты — ГГГГ-ММ-ДД. */
export interface ReleaseForecast { p50: string | null; p85: string | null; historyWeeks: number; minWeeks: number }
/** Строка списка «Релизы» (GitLab #392). */
export interface ReleaseListItem extends Omit<ProductRelease, 'projects'> {
  state: ReleaseState;
  startedAt: string | null;
  releasedAt: string | null;
  ownerName: string | null;
  /** Только у релиза в работе. */
  forecast: ReleaseForecast | null;
}
export interface ReleaseList {
  /** Продукт открытого проекта; null — все продукты или проект ни в какой не входит. */
  product: { id: number; title: string } | null;
  items: ReleaseListItem[];
  /** Продукты, где вы вправе завести релиз, и чего им для этого не хватает. */
  creatable: ReleaseProduct[];
}
export interface ReleaseProduct { id: number; title: string; gaps: string[] }
export interface NewRelease { productId: number; name: string; version: string | null; endsOn: string | null }

/** Сколько продукт успеет до срока релиза, если держать темп последних 12 недель (GitLab #392). */
export interface ReleaseCapacity {
  /** ГГГГ-ММ-ДД: работа начинается на следующий день. */
  from: string;
  /** Какой релиз до этого дня ещё идёт; null — начинаем сразу. */
  after: string | null;
  /** null — срока нет. */
  workDays: number | null;
  weeklyTasks: number;
  /** null — закрытые задачи почти не оценены. */
  weeklyPoints: number | null;
  /** null — открытых задач в релизе нет. */
  forecast: ReleaseForecast | null;
  historyWeeks: number;
  minWeeks: number;
}
export interface ReleaseBuildMilestone { id: number; title: string; dueAt: string | null; closed: boolean; criterion: string | null }
export interface ReleaseBuildPart {
  id: number;
  milestoneId: number | null;
  /** Стоит на доске релиза или в вехе: вынуть можно только там. */
  viaBoard: boolean;
  canChange: boolean;
  /** Сколько раз задачу переносили между релизами (#416). */
  releaseTransferCount?: number;
  /** Открытые задачи вне релиза, без которых эту не закончить. */
  waits: Array<{ id: number; key: string; title: string }>;
}
export interface ReleaseBuild { capacity: ReleaseCapacity; milestones: ReleaseBuildMilestone[]; parts: ReleaseBuildPart[] }
export interface ReleaseSuggestion { id: number; key: string; title: string; projectName: string; estimate: number | null; /** Пусто — готова к спринту. */ lacks: string[] }
export interface ReleaseSuggestions { total: number; ready: number; items: ReleaseSuggestion[] }
export interface CrossProjectBlockerRef {
  id: number | null;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  crossProject: true;
  hidden: boolean;
}
export interface ReleaseCrossProjectBlockerRisk {
  taskId: number;
  taskKey: string;
  taskTitle: string;
  taskProjectId: number | null;
  taskProjectName: string | null;
  blocker: CrossProjectBlockerRef;
}
export interface ReleaseCrossProjectBlockersResult {
  boardId: number;
  releaseId: number;
  count: number;
  items: ReleaseCrossProjectBlockerRisk[];
}

/** Карточка релиза: доли, паспорт, состояние и изменения после старта (GitLab #392). */
export interface ReleaseCard extends ProductRelease {
  state: ReleaseState;
  why: string | null;
  audience: string | null;
  success: string | null;
  owner: { id: number; name: string; active: boolean } | null;
  startedAt: string | null;
  releasedAt: string | null;
  /** Чего не хватает для запуска; у запущенного — что пропало уже после него. */
  missing: ReleaseMissing[];
  /** null — релиз не в работе. */
  changes: ReleaseChanges | null;
  /** null — релиз не в работе или пуст. */
  forecast: ReleaseForecast | null;
  /** Можно ли вам менять паспорт, запускать и закрывать: управляете доской или отвечаете за релиз. */
  canRun: boolean;
  /** Зафиксированные решения по незакрытым задачам при закрытии релиза (#427). */
  closeDecisions?: ReleaseCloseDecisionsSnapshot | null;
  /** Баги, найденные в этом релизе (`brokenInReleaseId = release.id`, #416). */
  foundInRelease?: ReleaseFoundBug[];
  /** Открытые кросс-проектные блокеры задач релиза (с RBAC-маскировкой, #432). */
  crossProjectBlockers?: ReleaseCrossProjectBlockerRisk[];
}
/** Не указанное остаётся как было, null — стереть. Срок — ГГГГ-ММ-ДД. */
export interface ReleaseInput {
  version?: string | null;
  endsOn?: string | null;
  why?: string | null;
  audience?: string | null;
  success?: string | null;
  ownerId?: number | null;
}
export interface TaskRelease extends ReleaseHead {
  /** Задача в релизе через его доску или веху: вынуть её можно только там. */
  viaBoard: boolean;
}
export interface TaskReleaseInfo { release: TaskRelease | null; choices: ReleaseHead[]; canChange: boolean }
export interface ReleaseCandidate {
  id: number;
  seq: number | null;
  title: string;
  statusName: string | null;
  projectName: string;
  taskKey: string | null;
}

/** Задача релиза в его карточке (GitLab #392). Оценок нет, если поле «Оценка» вам не видно. */
export interface ReleaseTask {
  id: number;
  key: string;
  title: string;
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  closedAt: string | null;
  assignee: { name: string; agent: boolean } | null;
  sprintName: string | null;
  labels: string[];
  severity: string | null;
  component: string | null;
  estimate: number | null;
  /** Оценка на старте релиза. */
  plannedEstimate: number | null;
  /** Сколько раз возвращали с проверки или из закрытых. */
  returns: number;
  /** Была в составе на старте. */
  planned: boolean;
  /** Перенесена из другого релиза; name null — тот релиз вам не виден. */
  carriedFrom: { name: string | null } | null;
  foundIn: string | null;
  addedAt: string | null;
  addedBy: string | null;
  reason: string | null;
  /** Сколько раз задачу переносили между релизами (#416). */
  releaseTransferCount?: number;
  /** Докуда дошёл код; null — кода нет или у проекта нет схемы выкладки. */
  code: { stage: string; live: boolean; reached: string | null; since: string | null } | null;
}
/** Баг, сломанный / найденный в этом релизе (`data.brokenInReleaseId`, #416). */
export interface ReleaseFoundBug {
  id: number;
  key: string;
  title: string;
  projectName: string | null;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  assignee: { name: string; agent: boolean } | null;
  severity: string | null;
  component: string | null;
  labels: string[];
  brokenInReleaseId: number;
  createdAt: string;
}
export interface ReportRegressionPayload {
  mode: 'reopen' | 'create_bug';
  brokenInReleaseId?: number | null;
  title?: string;
  description?: string;
  severity?: string;
  destination?: 'intake' | 'backlog';
}
export interface ReportRegressionResult {
  mode: 'reopen' | 'create_bug';
  recordId: number;
  originalTaskId: number;
  brokenInReleaseId: number | null;
  brokenInReleaseName: string | null;
  linkId: number | null;
}
/** Была в плане, а теперь её в релизе нет. */
export interface ReleaseGoneTask {
  id: number;
  key: string;
  title: string;
  plannedEstimate: number | null;
  goneAt: string | null;
  why: 'moved' | 'removed' | 'deleted' | 'duplicate';
  movedTo: string | null;
}
export interface ReleaseTasks { tasks: ReleaseTask[]; gone: ReleaseGoneTask[]; foundInRelease?: ReleaseFoundBug[] }

const ROOT = '/api/dev/product-releases';

export const devProductReleasesApi = {
  /** Релизы продукта, в который входит проект; null — всех доступных вам продуктов. */
  list: (projectId: number | null) => req<ReleaseList>(`${ROOT}${projectId === null ? '' : `?projectId=${projectId}`}`),
  /** Завести релиз вместе с его доской вех. */
  create: (input: NewRelease) => req<ReleaseHead>(ROOT, { method: 'POST', body: JSON.stringify(input) }),
  /** Сборка: ёмкость, вехи и части состава; null — релиз закрыт или не виден. */
  buildOf: (boardId: number) => req<{ build: ReleaseBuild | null }>(`${ROOT}/board/${boardId}/build`),
  /** Что добавить из бэклога продукта: готовые к спринту сверху. */
  suggestions: (boardId: number) => req<ReleaseSuggestions>(`${ROOT}/board/${boardId}/suggestions`),
  ofBoard: (boardId: number) => req<{ release: ReleaseCard | null }>(`${ROOT}/board/${boardId}`),
  /** Задачи релиза: план, перенос, добавленное после старта и ушедшее. */
  tasksOf: (boardId: number) => req<ReleaseTasks>(`${ROOT}/board/${boardId}/tasks`),
  /** Сделать доску вех продукта релизом, поменять паспорт, версию и срок — всё или ничего. */
  save: (boardId: number, input: ReleaseInput) =>
    req<ReleaseHead>(`${ROOT}/board/${boardId}`, { method: 'PUT', body: JSON.stringify(input) }),
  /** Запустить: состав на старте запоминается, повторный запуск ничего не меняет. */
  start: (boardId: number) => req<{ release: ReleaseCard | null }>(`${ROOT}/board/${boardId}/start`, { method: 'POST' }),
  candidates: (releaseId: number, q: string) =>
    req<{ items: ReleaseCandidate[] }>(`${ROOT}/${releaseId}/candidates?q=${encodeURIComponent(q)}`),
  ofTask: (recordId: number) => req<TaskReleaseInfo>(`${ROOT}/task/${recordId}`),
  /**
   * Добавить задачи в релиз или вынуть (releaseId: null). move — явный перенос из другого релиза.
   * fromCard — из карточки релиза: у идущего там обязательна причина.
   */
  setTasks: (recordIds: readonly number[], releaseId: number | null, opts: { move?: boolean; fromCard?: boolean; reason?: string } = {}) =>
    req<{ changed: number }>(`${ROOT}/tasks`, { method: 'PUT', body: JSON.stringify({ recordIds, releaseId, ...opts }) }),
  /** Зафиксировать регрессию по закрытой задаче (#416): переоткрыть или завести баг. */
  reportRegression: (taskId: number, payload: ReportRegressionPayload) =>
    req<ReportRegressionResult>(`/api/dev/tasks/${taskId}/report-regression`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  /** Кросс-проектные блокеры задач релиза как риск (#432). */
  crossBlockers: (boardId: number) =>
    req<ReleaseCrossProjectBlockersResult>(`/api/dev/releases/${boardId}/cross-blockers`),
};
