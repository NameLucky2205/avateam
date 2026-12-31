import type { SprintTaskDecisionInput } from './dev-sprints';
import type { ProjectRole, ProjectVisibilityInput, SprintDropReasonKey, TaskDiscipline, TaskReturnReason, TaskSeverity } from '@avateam/shared';
import { req } from '../http';
import type { WorkDetails } from './dev-my-work';
import { taskScopeQuery } from '../tasks/task-view-scope';
import { t } from '@/i18n';

// --- доски разработки ---
// Колонка может проецировать статус: перенос карточки в неё меняет статус
// записи, поэтому statusKey нужен и в интерфейсе — колонку с проекцией
// подписываем, чтобы перенос не выглядел безобидной перекладкой плитки.
export interface BoardColumn {
  id: number;
  name: string;
  color: string | null;
  position: number;
  statusKey: string | null;
  stage: 'backlog' | 'active' | 'waiting' | 'review' | 'done' | 'cancelled';
  wipLimit: number | null;
  wipMinutes: number | null;
}

export type EstimateScale = 'number' | 'fibonacci' | 'tshirt';

export interface BoardStatusTransitionTarget {
  toStatusId: number;
  toStatusKey: string;
  requireComment: boolean;
}

export interface BoardStatusTransitions {
  hasGraph: boolean;
  byFromStatusId: Record<number, BoardStatusTransitionTarget[]>;
  byFromStatusKey: Record<string, BoardStatusTransitionTarget[]>;
  wildcard: BoardStatusTransitionTarget[];
}

export type GitMrRuleEvent = 'draft' | 'opened' | 'merged';

export interface GitMrRule {
  event: GitMrRuleEvent;
  /** Целевая ветка: точное имя ('staging', 'main'), шаблон ('release/*') или '*'. */
  branch: string;
  /** Ключ статуса задачи или null («без действия»). */
  statusKey: string | null;
}

export interface Board {
  id: number;
  projectId: number | null;
  /** Название проекта из записи; null — доска не привязана ни к одному. */
  projectName: string | null;
  /** Ключ задач проекта доски («KZ» → KZ-60408); null или нет поля — общий AVA. */
  projectTaskKey?: string | null;
  /** Адрес логотипа проекта доски; null или нет поля — логотипа нет (GitLab #372). */
  projectLogoUrl?: string | null;
  /** В какой проект входит проект доски; null или нет поля — верхний уровень. */
  projectParentId?: number | string | null;
  /** Тип проекта доски: внутренний / внешний; null или нет поля — не указан. */
  projectKind?: ProjectKind | null;
  /** Проект доски отмечен как «сам продукт» (GitLab #386). */
  projectIsProduct?: boolean;
  /** Продукт, в который входит проект доски; null — его нет или он вам не виден. */
  projectProduct?: { id: number; title: string } | null;
  /** Доска — релиз продукта; null — обычная доска. */
  release?: { id: number; version: string | null } | null;
  projectCanManageVisibility?: boolean;
  projectVisibilityMode?: ProjectVisibilityInput['mode'];
  /**
   * Вправе ли смотрящий настраивать доску: колонки, WIP, автоматизация, архив,
   * закрытие спринта (GitLab #133). Нет поля (старый ответ) — решает сервер.
   */
  canManage?: boolean;
  name: string;
  kind: string;
  startsOn: string | null;
  endsOn: string | null;
  goal: string | null;
  /** Ёмкость доски-спринта в очках (GitLab #391); нет поля — старый ответ сервера. */
  capacity?: number | null;
  /** Двигать ли карточку самой при смене статуса задачи (жучок №55). */
  moveOnStatus: boolean;
  /** Автоматически закрывать родителя при закрытии всех подзадач (GitLab #334). */
  autoCloseParent?: boolean;
  /** Автоматически закрывать открытые подзадачи при закрытии родителя (GitLab #334). */
  autoCloseChildren?: boolean;
  /** Шкала оценки карточек доски (GitLab #156). Нет поля (старый ответ) — 'number'. */
  estimateScale?: EstimateScale;
  /** Правила смены статуса по событиям GitLab MR и целевой ветке (GitLab #355). */
  gitMrRules?: GitMrRule[] | null;
  position: number;
  closedAt: string | null;
  cardCount: number;
  /** Все карточки, включая выполненные (необязательно: старый ответ сервера). */
  totalCount?: number;
  columns: BoardColumn[];
}

export interface DeveloperCard {
  id: number;
  seq: number | null;
  title: string;
  boardId: number;
  boardName: string;
  columnName: string;
  stage: string;
  estimate: number | null;
  priority: number | null;
  dueAt: string | null;
  /** Когда создана задача (для оценки риска SLA, GitLab #333). */
  createdAt?: string | null;
  /** Серьёзность задачи разработки (P0/P1/P2/P3, GitLab #333). */
  severity?: string | null;
  /** Дедлайн SLA по серьёзности (ISO, GitLab #333). */
  slaDeadlineAt?: string | null;
  /** Итог SLA при закрытии ('met' | 'breached', GitLab #333). */
  slaOutcome?: string | null;
}

export interface DeveloperReport {
  cards: DeveloperCard[];
  points: number;
  overdue: number;
  inProgress: number;
  closedLast30: number;
}

/** Поточные метрики доски (фаза 1 scrum-метрик): считаются из истории статусов. */
export interface FlowMetrics {
  /** Выполнено сейчас: в колонке «Готово» или со статусом «Выполнена» (отменённые не входят). */
  doneCount: number;
  /** По скольким закрытым посчитано время выполнения (у остальных нет истории; жучок №166). */
  leadSamples?: number;
  /** По скольким посчитано время цикла. */
  cycleSamples?: number;
  cycleAvgDays: number | null;
  cycleMedianDays: number | null;
  leadAvgDays: number | null;
  leadMedianDays: number | null;
  wip: number;
  wipByUser: Array<{ name: string; count: number }>;
  factMinutes: number;
  /** Сумма оценок карточек доски — в очках, а не в часах. */
  estimatePoints: number;
  /** По каким задачам посчитано; встречи в скорость не входят (старый сервер не шлёт). */
  basis?: ReportBasis;
}

/** Срез отчётов по тому, чем задача заканчивается (GitLab #361). */
export type ReportSlice = 'all' | 'code' | 'nocode' | 'unsorted';
export interface ReportFilterInput { slice?: ReportSlice; discipline?: TaskDiscipline | null }
/** По каким задачам посчитан отчёт доски. */
export interface ReportBasis {
  slice: ReportSlice;
  discipline: TaskDiscipline | null;
  tasks: number;
  boardTasks: number;
  meetings: number;
}
/** Параметры среза в строку запроса; срез «все» и пустое направление не передаются. */
function reportFilterQuery(filter: ReportFilterInput | undefined, lead: '?' | '&'): string {
  const q = new URLSearchParams();
  if (filter?.slice && filter.slice !== 'all') q.set('slice', filter.slice);
  if (filter?.discipline) q.set('discipline', filter.discipline);
  const text = q.toString();
  return text ? `${lead}${text}` : '';
}

export interface ManagerReport {
  /** doneCards — сделано задач (старый сервер не шлёт): без оценок прогресс по задачам (жучок №166). */
  load: Array<{ userId: number; name: string; cards: number; doneCards?: number; points: number; donePoints: number }>;
  unassigned: number;
  risks: Array<{
    kind: 'unestimated' | 'overdue' | 'stale' | 'wip';
    recordId: number | null;
    title: string;
    detail: string;
  }>;
  /** По каким задачам посчитано (старый сервер не шлёт). */
  basis?: ReportBasis;
}

export interface ExecutiveBoard {
  id: number;
  name: string;
  /** Проект доски — различает одноимённые (жучок №166); старый сервер не шлёт. */
  projectName?: string | null;
  kind: string;
  endsOn: string | null;
  totalCards: number;
  doneCards: number;
  totalPoints: number;
  donePoints: number;
  /** Тип проекта доски: внутренний или внешний (старый сервер не шлёт). */
  projectKind?: ProjectKind | null;
  /** Проект доски отмечен продуктом (старый сервер не шлёт). */
  isProduct?: boolean;
}

export type WikiBlockInput =
  | { type: 'text'; html: string }
  | { type: 'board'; boardId: number; view: 'columns' | 'summary' };

export type WikiBlock =
  | { type: 'text'; html: string }
  | {
      type: 'board';
      boardId: number;
      name: string | null;
      closedAt: string | null;
      view: 'columns' | 'summary';
      summary: BoardSummary | null;
      columns: Array<{ name: string; cards: Array<{ id: number; seq: number | null; title: string }> }>;
    };

export type WikiKind = 'page' | 'folder';
export type WikiSpace = 'wiki' | 'helpdesk';

export interface HelpdeskKnowledgeAccess {
  canRead: boolean;
  canManage: boolean;
  teamIds: number[];
}

export interface HelpdeskKnowledgeHit {
  id: number;
  title: string;
  kind: WikiKind;
  matchedIn: string;
}

function wikiSpaceQuery(space: WikiSpace, projectId?: number | null): string {
  const params = new URLSearchParams();
  if (space === 'helpdesk') params.set('space', 'helpdesk');
  if (projectId != null) params.set('projectId', String(projectId));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** Иконка статьи: эмодзи, цветной кружок или картинка из нашего хранилища. */
export type WikiIcon =
  | { kind: 'emoji'; char: string }
  | { kind: 'color'; hex: string }
  | { kind: 'image'; key: string };

export interface WikiPageMeta {
  id: number;
  title: string;
  position: number;
  updatedAt: string;
  parentId: number | null;
  kind: WikiKind;
  icon: WikiIcon | null;
  archivedAt: string | null;
  isFavorite: boolean;
  /**
   * Права на вики (GitLab #134). Необязательные: старый ответ сервера их не
   * знает — тогда решает сервер при нажатии.
   */
  /** Пометка «только администраторам» на самой странице. */
  adminOnly?: boolean;
  /** 'restricted' — страница со всем вложенным закрыта списком доступа (GitLab #194). */
  accessMode?: WikiAccessMode;
  /** Смотрящий вправе настраивать доступ: автор страницы или администратор. */
  canManageAccess?: boolean;
  /** Удалить может автор или администратор; редактор по списку — нет. */
  canDelete?: boolean;
  /** Закрыта — сама или через предка: её видят только администраторы. */
  restricted?: boolean;
  /** Смотрящий вправе править, переносить, архивировать и удалять её. */
  canEdit?: boolean;
  /** Привязка к проекту (NULL — общая вики компании, GitLab #309). */
  projectId?: number | null;
  /** Признак шаблона вики (GitLab #309). */
  isTemplate?: boolean;
  /** Владелец статьи, отвечающий за её актуальность (GitLab #309). */
  ownerId?: number | null;
  ownerName?: string | null;
  freshnessStatus?: 'unverified' | 'verified' | 'review_due' | 'stale';
  verifiedAt?: string | null;
  reviewDueAt?: string | null;
  reviewIntervalDays?: number | null;
  viewCount?: number;
  lastViewedAt?: string | null;
}

export interface WikiTemplateItem {
  id: number;
  title: string;
  kind: WikiKind;
  space: WikiSpace;
  icon: WikiIcon | null;
  projectId: number | null;
  updatedAt: string;
  childCount: number;
  excerpt: string;
}

export type WikiAccessMode = 'all' | 'restricted';
export type WikiAccessLevel = 'view' | 'edit';
/** Доступ к странице и папке по списку (GitLab #194). */
export interface WikiAccess {
  mode: WikiAccessMode;
  owner: { id: number; name: string } | null;
  grants: Array<{ kind: 'user' | 'team'; id: number; name: string; level: WikiAccessLevel }>;
  /** Папка выше, закрытая списком: её список действует и на эту страницу. */
  inheritedFrom: { id: number; title: string } | null;
  canManage: boolean;
}
export interface WikiAccessInput {
  mode: WikiAccessMode;
  grants: Array<{ userId?: number; teamId?: number; level: WikiAccessLevel }>;
}

/** Комментарий читателя к странице вики (жучок №238). Права считает сервер. */
export interface WikiComment {
  id: number;
  pageId: number;
  authorId: number | null;
  authorName: string;
  text: string;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

export interface WikiPage extends WikiPageMeta {
  blocks: WikiBlock[];
  createdAt: string;
  createdByName: string | null;
  updatedByName: string | null;
}

/** Снимок версии страницы вики из истории (GitLab #323). */
export interface WikiPageRevision {
  id: number;
  pageId: number;
  title: string;
  content: string;
  blocks: WikiBlockInput[];
  editedBy: number | null;
  editedByName: string | null;
  createdAt: string;
}

/** Строка аналитики по проекту: задачи, вклад людей и агентов, расход. */
/**
 * Задачи проекта. overdue — просроченные без неразобранных; unsorted — «не
 * разобрано»: перенесены из Planfix/Weeek с истёкшим сроком и без исполнителя
 * в AVATEAM (GitLab #168). overdue + unsorted — «Задачи → Просроченные».
 */
export interface ProjectAnalyticsTasks {
  total: number; open: number; closed: number; overdue: number; unsorted: number;
  /** Только в разборе проекта: открытых без исполнителя и из них перенесённых. */
  unassigned?: number;
  unassignedImported?: number;
}

/** Где код проекта (GitLab #358); null — не указано. */
export type ProjectCodeMode = 'gitlab' | 'external' | 'none';

export interface ProjectCodeRepo {
  id: number;
  name: string;
  url: string;
}

/** Что о коде проекта объявлено явно: продукт, где код, репозитории. */
/** Тип проекта: внутренний — делаем для себя, внешний — для заказчика. */
export type ProjectKind = 'internal' | 'external';

export interface ProjectCode {
  /** null — не указано; старый сервер поля не шлёт. */
  kind?: ProjectKind | null;
  isProduct: boolean;
  /** Ключ задач проекта («KZ» → KZ-60408); null — общий AVA. Старый сервер поля не шлёт. */
  taskKey?: string | null;
  /** В какой проект входит; null — верхний уровень. Старый сервер поля не шлёт. */
  parentId?: number | null;
  /** Отметка «сам продукт» и чего продукту не хватает (GitLab #386). Старый сервер полей не шлёт. */
  isProductRoot?: boolean;
  productGaps?: string[];
  /** Продукт, в который входит проект; null — его нет или он вам не виден. */
  product?: { id: number; title: string } | null;
  /** Короткое описание проекта и заказчик внешнего проекта. Старый сервер полей не шлёт. */
  summary?: string;
  customer?: string;
  /** Заказчик как связь с записью контрагента; null или нет поля — не задан или скрыт (GitLab #372). */
  customerRecord?: { id: number; title: string } | null;
  codeMode: ProjectCodeMode | null;
  externalUrl: string;
  repos: ProjectCodeRepo[];
  /** Адрес логотипа проекта; нет поля или null — логотипа нет. */
  logoUrl?: string | null;
}

/** Настройка кода проекта для карточки: плюс варианты выбора и право менять. */
export interface ProjectCodeSettings extends ProjectCode {
  /** Ключ из названия для проекта без ключа; null — предложить нечего. */
  suggestedTaskKey?: string | null;
  repoOptions: ProjectCodeRepo[];
  canManage: boolean;
}

/** Участник проекта и его роли (GitLab #397). Роли на доступ и права не влияют. */
export interface ProjectMember {
  userId: number;
  name: string;
  isAgent: boolean;
  blocked: boolean;
  /** Отношение к проекту — от него зависит доступ. */
  membership: Array<'assignee' | 'participant' | 'auditor'>;
  roles: ProjectRole[];
}
export interface ProjectMembers { members: ProjectMember[]; canManage: boolean }
/** Роли текущего пользователя в одном проекте. */
export interface MyProjectRoles { projectId: number; projectName: string; roles: ProjectRole[] }

/** Схема выкладки проекта (GitLab #383): этапы по порядку и что считать «На проверке». */
export type DeployStageKind = 'test' | 'preprod' | 'prod';
export type DeployReviewOn = 'opened' | 'merged' | 'deployed';
export interface DeployTarget {
  /** null — для всех репозиториев проекта. */
  repoId: number | null;
  branch: string;
  environment: string;
}
export interface DeployStage {
  /** null — этап ещё не сохранён. */
  id: number | null;
  name: string;
  kind: DeployStageKind;
  targets: DeployTarget[];
}
export interface DeployScheme {
  enabled: boolean;
  reviewOn: DeployReviewOn;
  stages: DeployStage[];
}
export interface ProductRef { id: number; title: string }
/** Почему схема видимого продукта в проекте не действует (GitLab #386). */
export type DeploySchemeMismatch = { reason: 'off' } | { reason: 'no_repos' } | { reason: 'uncovered'; repoIds: number[] };
export interface DeploySchemeSettings {
  /** Своя схема; null — её не заводили. */
  scheme: DeployScheme | null;
  /** Действующая схема продукта: своей нет или она отложена. Старый сервер этих полей не знает. */
  productScheme?: DeployScheme | null;
  product?: ProductRef | null;
  /** Продукт, в который входит проект. */
  parentProduct?: ProductRef | null;
  mismatch?: DeploySchemeMismatch | null;
  /** У самого продукта — доступные вам проекты, которые возьмут его схему. */
  heirs?: ProductRef[];
  repos: Array<{ id: number; name: string; defaultBranch: string | null }>;
  /** Окружения, которые GitLab уже присылал по репозиториям проекта. */
  seen: Array<{ repoId: number; environment: string; branch: string; lastAt: string | null }>;
  canManage: boolean;
}

/** Кого затронет отметка «Сам продукт» или перенос проекта; список — только из доступных вам. */
export interface DeploySchemeImpact { product: ProductRef | null; leaving: ProductRef | null; projects: ProductRef[] }

export interface ProjectCodeInput {
  kind: ProjectKind | null;
  isProduct: boolean;
  taskKey: string | null;
  parentId: number | null;
  /** Нет поля — сервер отметку «сам продукт» не трогает. */
  isProductRoot?: boolean;
  /** Нет поля — сервер описание и заказчика не трогает. */
  summary?: string;
  customer?: string;
  /** Нет поля — связь с контрагентом не трогает; null — снять. */
  customerId?: number | null;
  codeMode: ProjectCodeMode | null;
  externalUrl: string;
  repoIds: number[];
}

export interface ProjectAnalyticsRow {
  projectId: number;
  hasOwner?: boolean;
  kind?: ProjectKind | null;
  taskKey?: string | null;
  parentId?: number | null;
  isProduct?: boolean;
  isProductRoot?: boolean;
  codeMode?: ProjectCodeMode | null;
  /** Адрес логотипа проекта; null или нет поля — логотипа нет (GitLab #372). */
  logoUrl?: string | null;
  name: string;
  status?: string | null;
  statusKey?: string | null;
  tasks: ProjectAnalyticsTasks;
  /** Закрытые задачи и записанные минуты — со стороны сотрудников. */
  people: { closed: number; minutes: number };
  /** То же со стороны агентов: час агента считается наравне с часом человека. */
  agents: { closed: number; minutes: number };
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  /** События по неделям, старые слева — шкала общая для всех проектов. */
  activity: number[];
}

export interface ProjectAnalyticsWeek {
  week: string;
  created: number;
  closed: number;
  minutes: number;
  tokens: number;
}

export interface ProjectPerformer {
  userId: number;
  name: string;
  login: string;
  isAgent: boolean;
  assigned: number;
  closed: number;
  minutes: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
}

export interface ProjectAnalyticsDetail {
  projectId: number;
  members?: Array<{ userId: number; name: string; role: string }>;
  repositories?: Array<{
    name: string;
    url: string;
    latest: Array<{ kind: 'commit' | 'mr'; ref: string; url: string }>;
  }>;
  code?: ProjectCode;
  canCreateDocument: boolean;
  name: string;
  tasks: ProjectAnalyticsTasks;
  weeks: ProjectAnalyticsWeek[];
  performers: ProjectPerformer[];
}

export interface BoardResult {
  boardId: number;
  name: string;
  closedAt: string;
  plannedPoints: number;
  donePoints: number;
  plannedCards: number;
  doneCards: number;
  carriedCards: number;
  /** Достигнута ли цель спринта (отметка при закрытии); null — без отметки. */
  goalAchieved: boolean | null;
}

export interface BoardCard {
  id: number;
  columnId: number;
  rank: number;
  title: string;
  seq: number | null;
  typeKey: string;
  statusKey: string | null;
  statusName: string | null;
  /** Статус ещё рабочий? false — задача завершена, где бы ни стояла карточка. */
  statusActive: boolean | null;
  dueAt: string | null;
  /** Когда создана задача (для оценки риска SLA, GitLab #333). */
  createdAt?: string | null;
  /** Дедлайн SLA по серьёзности (ISO, GitLab #333). */
  slaDeadlineAt?: string | null;
  /** Итог SLA при закрытии ('met' | 'breached', GitLab #333). */
  slaOutcome?: string | null;
  estimate: number | null;
  priority: number | null;
  /** Серьёзность (P0–P3), компонент и окружение (GitLab #331, #338). */
  severity?: TaskSeverity | null;
  component?: string | null;
  environment?: string | null;
  /** Направление работы: frontend, backend, design, management и др. (GitLab #359). */
  discipline?: TaskDiscipline | null;
  frozen: boolean;
  tags: string[];
  ttype: string | null;
  subtasks: number;
  subtasksDone: number;
  /** Родитель карточки: null — самостоятельная задача. */
  parentId?: number | null;
  subtaskPreview: Array<{ id: number; title: string; done: boolean }>;
  assignees: Array<{ id: number; name: string; role?: string }>;
  /** Смотрящий вправе двигать карточку; false — наблюдатель или посторонний (жучки №228, №230). */
  canChange?: boolean;
  /** Первичное размещение на этой доске (перенос меняет статус задачи). */
  isPrimary?: boolean;
  /** Количество открытых блокирующих записей (GitLab #155). */
  blockedByCount?: number;
  /** Названия открытых блокирующих записей для подсказки на карточке. */
  blockedByTitles?: string[];
  /** Ключи открытых блокирующих записей («AVA-61234», GitLab #335). */
  blockedByKeys?: string[];
  /** Структурированные открытые блокеры для бейджа и диалога предупреждения (вкл. кросс-проектные, #432). */
  blockedBy?: Array<{
    id: number;
    key: string;
    title: string;
    projectId?: number | null;
    projectName?: string | null;
    crossProject?: boolean;
    hidden?: boolean;
  }>;
  /** Количество открытых записей, которые блокирует эта карточка (GitLab #335). */
  blockingCount?: number;
  /** Код задачи коротко (GitLab #164–#166); нет связей с кодом — нет поля. */
  git?: BoardCardGit;
}

/** Сводка кода задачи для карточки доски. */
export interface BoardCardGit {
  mr: 'opened' | 'draft' | 'merged' | 'closed' | null;
  pipeline: string | null;
  stages: string[];
  deployFailed: boolean;
  /** Код ещё не на последнем этапе схемы: перед «Готово» доска предупредит (GitLab #384). */
  unreleased?: true;
}

/** Задача, которую можно добавить на доску («Добавить существующую задачу»). */
export interface BoardCandidate {
  id: number;
  seq: number | null;
  title: string;
  statusName: string | null;
  /** Старый сервер этих полей не шлёт — тогда спрашивает он сам (409). */
  statusKey?: string | null;
  statusActive?: boolean | null;
  /** Уже стоит на другой доске, и статус ведёт то размещение. */
  placed?: boolean;
}

/** Строка раздела «Мои задачи»: задача плюс место, где она лежит. */
/** Итог переноса задач GitLab в проект (GitLab #372). */
export interface ProjectIssueSync {
  repos: string[]; total: number; created: number; updated: number; skipped: number; placed: number;
  errors: Array<{ issue: string; error: string }>; boardId: number | null; sourceTag: string;
}

/** Отборы списка задач досок: на мне, я постановщик, наблюдаю, все, задачи сотрудника. */
export type TaskListScope = 'mine' | 'created' | 'watching' | 'all' | 'user';

export interface MyCard {
  id: number;
  seq: number | null;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  statusActive: boolean | null;
  dueAt: string | null;
  /** Когда создана задача (для оценки риска SLA, GitLab #333). */
  createdAt?: string | null;
  /** Серьёзность задачи разработки (P0/P1/P2/P3, GitLab #333). */
  severity?: string | null;
  /** Дедлайн SLA по серьёзности (ISO, GitLab #333). */
  slaDeadlineAt?: string | null;
  /** Итог SLA при закрытии ('met' | 'breached', GitLab #333). */
  slaOutcome?: string | null;
  priority: number | null;
  boardId: number;
  boardName: string;
  projectName: string | null;
  columnName: string;
  /** Этап колонки; нет поля — старый сервер. */
  columnStage?: string | null;
}

export interface BoardSummary {
  totalPoints: number;
  donePoints: number;
  totalCards: number;
  doneCards: number;
  unestimated: number;
  startsOn: string | null;
  endsOn: string | null;
  burn: Array<{ date: string; done: number }>;
  /** Итог закрытой доски; null — открыта. Необязательно: старый ответ сервера (GitLab #139). */
  closing?: BoardClosing | null;
}

/** Закрытая доска: снимок закрытия и где теперь её задачи (GitLab #139). */
export interface BoardClosing {
  closedAt: string;
  /** Снимок «Закрыть спринт»; null — доску закрыли «В архив», итог не фиксировался. */
  result: {
    plannedPoints: number;
    donePoints: number;
    plannedCards: number;
    doneCards: number;
    carriedCards: number;
    goalAchieved: boolean | null;
  } | null;
  openCards: number;
  cancelledCards: number;
  /** Доски, где теперь главное место задач этой доски (только видимые вам). */
  movedTo: Array<{ boardId: number; name: string; cards: number }>;
}

/** Предпросмотр/результат массового включения move_on_status (GitLab #336). */
export interface EnableMoveOnStatusMove {
  recordId: number;
  title: string;
  statusKey: string;
  fromColumnId: number;
  fromColumnName: string;
  toColumnId: number;
  toColumnName: string;
}

export interface EnableMoveOnStatusBoardReport {
  boardId: number;
  boardName: string;
  moves: EnableMoveOnStatusMove[];
}

/** Отчёт переноса направления из тегов (GitLab #359). */
export interface DisciplineTransferReport {
  dryRun: boolean;
  undo: boolean;
  /** Задач без направления (при откате — задач с направлением от переноса). */
  candidates: number;
  byDiscipline: Record<TaskDiscipline, number>;
  ambiguous: number;
  /** Правило для спорных, с которым посчитан отчёт. */
  ambiguousMode?: DisciplineAmbiguousMode;
  /** Сколько спорных задач получит направление по правилу; входит в byDiscipline. */
  resolved?: number;
  /** Сочетания направлений у спорных задач, до правила. */
  ambiguousCombos?: Array<{ disciplines: TaskDiscipline[]; count: number; resolvesTo: TaskDiscipline | null }>;
  untagged: number;
  changed: number;
  sample: Array<{ recordId: number; title: string; tags: string[]; discipline: TaskDiscipline }>;
}

/** Что делать, когда теги задачи называют несколько направлений. */
export type DisciplineAmbiguousMode = 'skip' | 'first' | 'priority';

export interface EnableMoveOnStatusReport {
  boards: EnableMoveOnStatusBoardReport[];
  totalBoards: number;
  totalMoves: number;
  dryRun?: boolean;
}

export type ReleaseCloseDecisionAction = 'next_release' | 'backlog' | 'drop';

export interface ReleaseCloseDecisionInput {
  recordId: number;
  action: ReleaseCloseDecisionAction;
  dropReason?: SprintDropReasonKey;
  dropNote?: string;
  targetReleaseId?: number | null;
  targetBoardId?: number | null;
  closeChildren?: boolean;
}

export interface ReleaseCloseDecisionRecord {
  recordId: number;
  title: string;
  action: ReleaseCloseDecisionAction;
  dropReason?: SprintDropReasonKey;
  dropNote?: string;
  targetReleaseId?: number | null;
  targetReleaseName?: string | null;
  targetBoardId?: number | null;
}

export interface ReleaseCloseDecisionsSummary {
  done: number;
  movedToNext: number;
  returnedToBacklog: number;
  dropped: number;
}

export interface ReleaseCloseDecisionsSnapshot {
  decisions: ReleaseCloseDecisionRecord[];
  summary: ReleaseCloseDecisionsSummary;
  closedAt: string;
  closedBy: number | null;
}

export interface ReleaseOpenTask {
  id: number;
  key?: string;
  title: string;
  statusKey?: string | null;
  statusName: string | null;
  projectName?: string | null;
  assigneeName?: string | null;
  viaBoard?: boolean;
  openChildren?: number;
  canChange?: boolean;
}

export interface ReleaseTargetOption {
  id: number;
  name: string;
  kind: Board['kind'];
  projectId: number | null;
  projectName: string | null;
}

export interface ReleaseCloseDefaultDecision {
  action: ReleaseCloseDecisionAction;
  dropReason?: SprintDropReasonKey;
  dropNote?: string;
  targetReleaseId?: number | null;
  targetBoardId?: number | null;
  closeChildren?: boolean;
}

export interface ReleaseClosePreview {
  boardId: number;
  boardName: string;
  openCount: number;
  openTasks: ReleaseOpenTask[];
  openTasksTruncated?: boolean;
  targetOptions: ReleaseTargetOption[];
  /** Релиз продукта (GitLab #386, #427): куда уйдут незакрытые задачи проектов; null — обычная доска вех. */
  release?: {
    id: number;
    version: string | null;
    openVisible: number;
    openTasks?: ReleaseOpenTask[];
    openTasksTruncated?: boolean;
    targets: Array<{ id: number; boardId: number; name: string; version: string | null }>;
  } | null;
}

export const boardsApi = {
  // Имя параметра — «project»: сервер читает req.query.project, и с прежним
  // ?projectId= фильтр по проекту молча не применялся.
  list: (projectId?: number | null) =>
    req<Board[]>(`/api/boards?${taskScopeQuery()}${projectId != null ? `&project=${projectId}` : ''}`),
  /** everyone — все карточки доски, даже если на экране выбраны «мои». */
  cards: (boardId: number, everyone = false) =>
    req<BoardCard[]>(`/api/boards/${boardId}/cards?${everyone ? 'taskScope=all' : taskScopeQuery()}`),
  transitions: (boardId: number) => req<BoardStatusTransitions>(`/api/boards/${boardId}/transitions`),
  candidates: (boardId: number, q: string) =>
    req<BoardCandidate[]>(`/api/boards/${boardId}/candidates?q=${encodeURIComponent(q)}`),
  create: (body: { name: string; kind?: string; projectId?: number | null; startsOn?: string | null; endsOn?: string | null; goal?: string | null; capacity?: number | null; moveOnStatus?: boolean; autoCloseParent?: boolean; autoCloseChildren?: boolean; estimateScale?: EstimateScale; gitMrRules?: GitMrRule[] | null }) =>
    req<Board>('/api/boards', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: number, body: {
    name?: string; kind?: string; projectId?: number | null;
    startsOn?: string | null; endsOn?: string | null; goal?: string | null; capacity?: number | null;
    /** Двигать карточку при смене статуса задачи (жучок №55). */
    moveOnStatus?: boolean;
    /** Автоматически закрывать родителя при закрытии всех подзадач (GitLab #334). */
    autoCloseParent?: boolean;
    /** Автоматически закрывать открытые подзадачи при закрытии родителя (GitLab #334). */
    autoCloseChildren?: boolean;
    /** Шкала оценки карточек доски (GitLab #156). */
    estimateScale?: EstimateScale;
    /** Правила смены статуса по событиям GitLab MR и целевой ветке (GitLab #355). */
    gitMrRules?: GitMrRule[] | null;
  }) =>
    req<Board>(`/api/boards/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  remove: (id: number) => req<{ ok: true }>(`/api/boards/${id}`, { method: 'DELETE' }),
  /** Удалить пустой проект: с задачами сервер откажет (409) и отправит в архив. */
  /** Завести открытые задачи GitLab из репозиториев проекта в проект; повтор дублей не создаёт. */
  syncProjectIssues: (projectId: number) => req<ProjectIssueSync>(`/api/projects/${projectId}/sync-issues`, { method: 'POST' }),
  deleteProject: (projectId: number) => req<{ ok: true; boards: number }>(`/api/projects/${projectId}`, { method: 'DELETE' }),
  /** Вернуть доски из архива: открыть и восстановить статусы отменённых задач. */
  unarchive: (boardIds: number[]) =>
    req<{ boards: number; tasks: number }>('/api/boards/unarchive', {
      method: 'POST', body: JSON.stringify({ boardIds }),
    }),
  wikiPages: (space: WikiSpace = 'wiki', projectId?: number | null) =>
    req<WikiPageMeta[]>(`/api/dev/wiki${wikiSpaceQuery(space, projectId)}`),
  wikiPage: (id: number, space: WikiSpace = 'wiki') => req<WikiPage>(`/api/dev/wiki/${id}${wikiSpaceQuery(space)}`),
  wikiTemplates: (space: WikiSpace = 'wiki') =>
    req<WikiTemplateItem[]>(`/api/dev/wiki/templates${wikiSpaceQuery(space)}`),
  createWikiFromTemplate: (body: { templateId: number; title?: string; parentId?: number | null; projectId?: number | null }) =>
    req<WikiPageMeta>('/api/dev/wiki/from-template', { method: 'POST', body: JSON.stringify(body) }),
  createWikiPage: (body: {
    title: string;
    blocks: WikiBlockInput[];
    parentId?: number | null;
    kind?: WikiKind;
    space?: WikiSpace;
    projectId?: number | null;
    isTemplate?: boolean;
  }) =>
    req<WikiPageMeta>('/api/dev/wiki', { method: 'POST', body: JSON.stringify(body) }),
  updateWikiPage: (id: number, body: { title: string; blocks: WikiBlockInput[]; parentId?: number | null }) =>
    req<{ ok: true }>(`/api/dev/wiki/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  // Точечная правка: имя/родитель из дерева, текст из редактора страницы, блоки досок.
  patchWikiPage: (
    id: number,
    body: {
      title?: string;
      parentId?: number | null;
      html?: string;
      boards?: Array<{ boardId: number; view: 'columns' | 'summary' }>;
      // null — снять иконку, отсутствие поля — не трогать.
      icon?: WikiIcon | null;
      /** «Только администраторам» — ставит и снимает администратор (GitLab #134). */
      adminOnly?: boolean;
      projectId?: number | null;
      isTemplate?: boolean;
    },
  ) => req<{ ok: true; updatedAt: string | null }>(`/api/dev/wiki/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  /** Перенос в дереве: родитель (null — верхний уровень) и сосед, перед кем встать (null — в конец). */
  moveWikiPage: (id: number, to: { parentId: number | null; beforeId: number | null }) =>
    req<{ ok: true }>(`/api/dev/wiki/${id}/move`, { method: 'POST', body: JSON.stringify(to) }),
  /** В архив и обратно — вместе с подстраницами. */
  archiveWikiPage: (id: number, archived: boolean) =>
    req<{ ok: true; pages: number }>(`/api/dev/wiki/${id}/archive`, {
      method: 'POST', body: JSON.stringify({ archived }),
    }),
  favoriteWikiPage: (id: number, favorite: boolean) =>
    req<{ ok: true; favorite: boolean }>(`/api/dev/wiki/${id}/favorite`, {
      method: 'POST', body: JSON.stringify({ favorite }),
    }),
  duplicateWikiPage: (id: number) =>
    req<WikiPageMeta>(`/api/dev/wiki/${id}/duplicate`, { method: 'POST' }),
  wikiAccess: (id: number) => req<WikiAccess>(`/api/dev/wiki/${id}/access`),
  setWikiAccess: (id: number, body: WikiAccessInput) =>
    req<WikiAccess>(`/api/dev/wiki/${id}/access`, { method: 'PUT', body: JSON.stringify(body) }),
  wikiComments: (pageId: number) => req<WikiComment[]>(`/api/dev/wiki/${pageId}/comments`),
  wikiRevisions: (pageId: number) => req<WikiPageRevision[]>(`/api/dev/wiki/${pageId}/revisions`),
  restoreWikiRevision: (pageId: number, revId: number) =>
    req<WikiPage>(`/api/dev/wiki/${pageId}/revisions/${revId}/restore`, { method: 'POST' }),
  addWikiComment: (pageId: number, text: string) =>
    req<WikiComment>(`/api/dev/wiki/${pageId}/comments`, { method: 'POST', body: JSON.stringify({ text }) }),
  editWikiComment: (commentId: number, text: string) =>
    req<WikiComment>(`/api/dev/wiki-comments/${commentId}`, { method: 'PUT', body: JSON.stringify({ text }) }),
  deleteWikiComment: (commentId: number) =>
    req<{ ok: true }>(`/api/dev/wiki-comments/${commentId}`, { method: 'DELETE' }),
  uploadWikiImage: async (
    pageId: number, file: File
  ): Promise<{ id: number; key: string; url: string; filename: string; mime: string; size: number }> => {
    // Тело — сырые байты, как у картинок записи.
    const r = await fetch(`/api/dev/wiki/${pageId}/images?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
      },
      body: file,
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error || t('Не удалось загрузить картинку'));
    }
    return r.json();
  },
  /** Документ в статью: в тексте он ссылкой, скачивается по /api/wiki-files/<ключ>. */
  uploadWikiFile: async (
    pageId: number, file: File
  ): Promise<{ id: number; key: string; url: string; filename: string; mime: string; size: number }> => {
    const r = await fetch(`/api/dev/wiki/${pageId}/files?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
      },
      body: file,
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error || t('Не удалось загрузить файл'));
    }
    return r.json();
  },
  deleteWikiPage: (id: number) =>
    req<{ ok: true }>(`/api/dev/wiki/${id}`, { method: 'DELETE' }),
  developerReport: (userId?: number) =>
    req<DeveloperReport>(`/api/dev/reports/developer${userId != null ? `?userId=${userId}` : ''}`),
  managerReport: (boardId: number, filter?: ReportFilterInput) =>
    req<ManagerReport>(`/api/dev/reports/manager?boardId=${boardId}${reportFilterQuery(filter, '&')}`),
  flowMetrics: (boardId: number, filter?: ReportFilterInput) =>
    req<FlowMetrics>(`/api/dev/reports/flow/${boardId}${reportFilterQuery(filter, '?')}`),
  executiveReport: () => req<ExecutiveBoard[]>('/api/dev/reports/executive'),
  archive: (boardIds: number[]) =>
    req<{ boards: number; tasks: number }>('/api/boards/archive', {
      method: 'POST', body: JSON.stringify({ boardIds }),
    }),
  results: (limit?: number) =>
    req<BoardResult[]>(`/api/boards/results${limit != null ? `?limit=${limit}` : ''}`),
  /** Аналитика по всем проектам: задачи, люди против агентов, время, токены. */
  projectAnalytics: (weeks?: number) =>
    req<ProjectAnalyticsRow[]>(`/api/projects/analytics${weeks != null ? `?weeks=${weeks}` : ''}`),
  /** Разбор одного проекта: динамика по неделям и вклад исполнителей. */
  projectDetail: (projectId: number, weeks?: number) =>
    req<ProjectAnalyticsDetail>(`/api/projects/${projectId}/analytics${weeks != null ? `?weeks=${weeks}` : ''}`),
  /** Продукт и код проекта: настройка, варианты репозиториев и право менять (GitLab #358). */
  projectCode: (projectId: number) => req<ProjectCodeSettings>(`/api/projects/${projectId}/code`),
  /** Схема выкладки проекта: этапы, ветки, окружения и правило «На проверке» (GitLab #383). */
  deployScheme: (projectId: number) => req<DeploySchemeSettings>(`/api/projects/${projectId}/deploy-scheme`),
  /** useProduct: false — больше не брать схему у продукта, даже если своя выключена. */
  saveDeployScheme: (projectId: number, scheme: DeployScheme & { useProduct?: false }) =>
    req<DeploySchemeSettings>(`/api/projects/${projectId}/deploy-scheme`, { method: 'PUT', body: JSON.stringify(scheme) }),
  /** Брать схему у продукта; свои этапы сохраняются (GitLab #386). */
  takeProductScheme: (projectId: number) =>
    req<DeploySchemeSettings>(`/api/projects/${projectId}/deploy-scheme/from-product`, { method: 'POST' }),
  /** parentId не указан — проект становится или перестаёт быть продуктом; null — переезжает на верхний уровень. */
  deploySchemeImpact: (projectId: number, parentId?: number | null) =>
    req<DeploySchemeImpact>(`/api/projects/${projectId}/deploy-scheme/impact${parentId === undefined ? '' : `?parentId=${parentId ?? ''}`}`),
  /** Команда проекта с ролями (GitLab #397). */
  projectMembers: (projectId: number) => req<ProjectMembers>(`/api/projects/${projectId}/members`),
  /** Роли участника целиком; пустой список снимает все. Доступ и права не меняются. */
  saveMemberRoles: (projectId: number, userId: number, roles: readonly ProjectRole[]) =>
    req<ProjectMembers>(`/api/projects/${projectId}/members/${userId}/roles`, { method: 'PUT', body: JSON.stringify({ roles }) }),
  /** Мои роли во всех моих проектах: что показывать в «Моей работе». */
  myProjectRoles: () => req<MyProjectRoles[]>('/api/projects/my-roles'),
  /** Логотип проекта: сервер сам приводит картинку к квадрату 256×256. */
  uploadProjectLogo: (projectId: number, file: File) =>
    req<{ logoUrl: string | null }>(`/api/projects/${projectId}/logo`, {
      method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' },
    }, { timeoutMs: 30_000, timeoutMessage: t('Логотип загружается слишком долго. Повторите попытку.') }),
  removeProjectLogo: (projectId: number) =>
    req<{ logoUrl: null }>(`/api/projects/${projectId}/logo`, { method: 'DELETE' }),
  saveProjectCode: (projectId: number, input: ProjectCodeInput) =>
    req<ProjectCodeSettings>(`/api/projects/${projectId}/code`, { method: 'PUT', body: JSON.stringify(input) }),
  close: (boardId: number, carryToBoardId: number | null, goalAchieved?: boolean | null, decisions?: SprintTaskDecisionInput[]) =>
    req<BoardResult>(`/api/boards/${boardId}/close`, {
      method: 'POST', body: JSON.stringify({ carryToBoardId, goalAchieved: goalAchieved ?? null, ...(decisions ? { decisions } : {}) }),
    }),
  closeReleaseCheck: (boardId: number) =>
    req<ReleaseClosePreview>(`/api/dev/releases/${boardId}/close-check`),
  closeRelease: (
    boardId: number,
    opts: {
      carryoverBoardId?: number | null;
      carryoverRelease?: string | null;
      carryoverReleaseId?: number | null;
      decisions?: readonly ReleaseCloseDecisionInput[];
      defaultDecision?: ReleaseCloseDefaultDecision | null;
      forceLeaveOpen?: boolean;
    } = {},
  ) =>
    req<BoardResult>(`/api/dev/releases/${boardId}/close`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
  summary: (boardId: number) => req<BoardSummary>(`/api/boards/${boardId}/summary?${taskScopeQuery()}`),
  addColumn: (boardId: number, name: string) =>
    req<BoardColumn>(`/api/boards/${boardId}/columns`, {
      method: 'POST', body: JSON.stringify({ name }),
    }),
  /** Быстрая карточка «Разработки»: исполнители и срок необязательны. */
  quickCard: (body: {
    columnId: number; title: string;
    /** Одиночный оставлен для старых вызовов; список сильнее. */
    assigneeId?: number | null;
    assigneeIds?: readonly number[];
    dueAt?: string | null; estimate?: number | null;
    /** Согласие завести карточку сверх WIP-лимита колонки (GitLab #107). */
    overWip?: boolean;
  }) =>
    req<{ recordId: number; statusChanged: boolean }>('/api/boards/cards', {
      method: 'POST', body: JSON.stringify(body),
    }),
  setEstimate: (recordId: number, points: number | null) =>
    req<{ ok: true }>(`/api/boards/cards/${recordId}/estimate`, {
      method: 'PATCH', body: JSON.stringify({ points }),
    }),
  /** keptProject — проект закрытой доски, оставленный задаче (жучок №158); старый сервер его не шлёт. */
  removeCard: (boardId: number, recordId: number) =>
    req<{ ok: true; keptProject?: { id: number; title: string | null } | null }>(
      `/api/boards/${boardId}/cards/${recordId}`, { method: 'DELETE' },
    ),
  deleteColumn: (boardId: number, columnId: number, moveTo?: number | null) =>
    req<{ moved: number }>(
      `/api/boards/${boardId}/columns/${columnId}${moveTo != null ? `?moveTo=${moveTo}` : ''}`,
      { method: 'DELETE' },
    ),
  patchColumn: (id: number, patch: { name?: string; color?: string | null; stage?: string; statusKey?: string | null; wipLimit?: number | null }) =>
    req<{ ok: true }>(`/api/boards/columns/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  /** Задачи со всех досок по отбору «Моей работы» — с шагом пути, релизом и оценкой (GitLab #388). */
  taskList: (
    scope: TaskListScope, includeDone: boolean, offset: number,
    opts: { userId?: number; exclude?: readonly number[] } = {},
  ) => req<{ items: Array<MyCard & WorkDetails>; total: number; limit: number }>(
    `/api/boards/task-list?scope=${scope}&done=${includeDone ? 1 : 0}&offset=${offset}&details=1`
    + (opts.userId != null ? `&userId=${opts.userId}` : '')
    + (opts.exclude?.length ? `&exclude=${opts.exclude.join(',')}` : ''),
  ),
  myCards: (includeDone = false) =>
    req<MyCard[]>(`/api/boards/my-cards${includeDone ? '?done=1' : ''}`),
  /** Новый порядок колонок — весь ряд целиком, слева направо. */
  reorderColumns: (boardId: number, columnIds: readonly number[]) =>
    req<{ columns: BoardColumn[] }>(`/api/boards/${boardId}/columns/order`, {
      method: 'PATCH', body: JSON.stringify({ columnIds }),
    }),
  /**
   * reopen — согласие вернуть закрытую задачу в работу, если колонка новой
   * для неё доски сменит статус; без него сервер отвечает 409 (жучки №148, №158).
   */
  move: (
    recordId: number, columnId: number, rank?: number, fromBoardId?: number,
    opts: {
      reopen?: boolean;
      closeChildren?: boolean;
      overWip?: boolean;
      comment?: string;
      returnReason?: TaskReturnReason;
      returnNote?: string;
    } = {},
  ) =>
    req<{ statusChanged: boolean }>('/api/boards/move', {
      method: 'POST', body: JSON.stringify({ recordId, columnId, rank, fromBoardId, ...opts }),
    }),
  /** Перенос направления из тегов: по умолчанию предпросмотр; undo снимает только проставленное переносом (GitLab #359). */
  disciplineFromTags: (body: { dryRun?: boolean; undo?: boolean; ambiguous?: DisciplineAmbiguousMode } = {}) =>
    req<DisciplineTransferReport>('/api/dev/tasks/discipline-from-tags', {
      method: 'POST', body: JSON.stringify(body),
    }),
  /** Массовое включение связи «статус ↔ колонка» с предпросмотром переносов (GitLab #336). */
  enableMoveOnStatus: (body: { boardIds?: number[]; dryRun?: boolean } = {}) =>
    req<EnableMoveOnStatusReport>('/api/dev/boards/enable-move-on-status', {
      method: 'POST', body: JSON.stringify(body),
    }),
  /** Добавить связь любого вида (включая duplicate) из панели задачи (GitLab #155). */
  addTaskLink: (id: number, toId: number, kind: 'rel' | 'depends' | 'blocks' | 'duplicate') =>
    req<Array<{
      id: number; fromId: number; toId: number; kind: 'rel' | 'depends' | 'blocks' | 'duplicate';
      otherId: number; dir: 'out' | 'in'; otherTitle: string; otherTypeKey: string;
      otherTypeName?: string | null; otherStatusKey: string | null; otherStatusName: string | null;
      derivedAs?: string;
    }>>(`/api/records/${id}/links`, {
      method: 'POST', body: JSON.stringify({ toId, kind }),
    }),
};
