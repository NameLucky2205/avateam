import { req } from './http';
import type { ProjectProgress } from './records/project-progress';
import { taskScopeParams, taskScopeQuery, type TaskScopeRequest } from './tasks/task-view-scope';
import { authHeader } from './auth';
import { fileNameFromDisposition } from './records/page-files';
import type { Person } from './lib/people';
import type { PartyVerification, PartyVerifiedField, ProjectVisibilityInfo, TaskReturnReason } from '@avateam/shared';
import { aiApi } from './api/ai';
import { boardsApi, type DeployScheme, type HelpdeskKnowledgeAccess, type HelpdeskKnowledgeHit } from './api/boards';
import { calendarApi } from './api/calendar';
import { financeApi } from './api/finance';
import { intakeApi } from './api/intake';
import { devProjectUpdatesApi } from './api/dev-project-updates';
import { devReleasesApi } from './api/dev-releases';
import { devForecastApi } from './api/dev-forecast';
import { devCodeApi } from './api/dev-code';
import { devReportsApi } from './api/dev-reports';
import { devMyWorkApi } from './api/dev-my-work';
import { devOverviewApi } from './api/dev-overview';
import { devProductReleasesApi } from './api/dev-product-releases';
import { devProductVersionsApi } from './api/dev-product-versions';
import { devProjectsApi } from './api/dev-projects';
import { devRoadmapApi } from './api/dev-roadmap';
import { devSprintsApi } from './api/dev-sprints';
import { devBacklogApi } from './api/dev-backlog';
import { devIdeasApi } from './api/dev-ideas';
import { devAgentRunsApi } from './api/dev-agent-runs';
import { devIncidentsApi } from './api/dev-incidents';
import { devQaApi } from './api/dev-qa';
import { devEpicsApi } from './api/dev-epics';
import { devDecisionsApi } from './api/dev-decisions';
import { devViewsApi } from './api/dev-views';
import { devDeliveriesApi } from './api/dev-deliveries';
import { devPublicationsApi } from './api/dev-publications';
import { devSecurityApi } from './api/dev-security';
import { devDesignApi } from './api/dev-design';
import { devDocsReminderApi } from './api/dev-docs-reminder';
import { devRepoDocsApi } from './api/dev-repo-docs';
import { meetingOutcomesApi } from './api/meeting-outcomes';
import { kbEngagementApi } from './api/kb-engagement';
import { kbHealthApi } from './api/kb-health';
import { devAgentAnalyticsApi } from './api/dev-agent-analytics';
import type { TaskResolution } from './dev/task-resolution';
import {
  mailApi,
  type MailConvertInput as BaseMailConvertInput,
  type MailConvertResult as BaseMailConvertResult,
} from './api/mail';
import { reportsApi, type OverviewPeriod, type OverviewScope } from './api/reports';
import { t } from '@/i18n';

export type * from './api/ai';
export type * from './api/boards';
export type * from './api/calendar';
export type * from './api/finance';
export type * from './api/intake';
export type * from './api/dev-project-updates';
export type * from './api/dev-releases';
export type * from './api/dev-forecast';
export type * from './api/dev-sprints';
export type * from './api/dev-backlog';
export type * from './api/dev-product-releases';
export type * from './api/dev-roadmap';
export type * from './api/dev-ideas';
export type * from './api/dev-agent-runs';
export type * from './api/dev-qa';
export type * from './api/dev-epics';
export type * from './api/dev-decisions';
export type * from './api/dev-views';
export type * from './api/dev-deliveries';
export type * from './api/dev-publications';
export type * from './api/dev-security';
export type * from './api/dev-design';
export type * from './api/dev-docs-reminder';
export type * from './api/dev-repo-docs';
export type * from './api/meeting-outcomes';
export type * from './api/kb-engagement';
export type * from './api/kb-health';
export type * from './api/dev-agent-analytics';
export type * from './api/mail';
export type * from './api/reports';

export type MailConvertTarget = BaseMailConvertInput['target'] | 'dev_task';
export interface MailConvertInput extends Omit<BaseMailConvertInput, 'target'> {
  target: MailConvertTarget;
}
export interface MailConvertResult extends Omit<BaseMailConvertResult, 'objectTypeKey'> {
  objectTypeKey: BaseMailConvertResult['objectTypeKey'] | 'dev_task';
}

export interface EscalateTicketToDevInput {
  projectId?: number | null;
  title?: string;
  severity?: 'p0' | 'p1' | 'p2' | 'p3';
  summary?: string;
  pauseTicketSla?: boolean;
}
export interface EscalateTicketToDevResult {
  taskId: number;
  linkId: number;
  ticketStatusKey: string | null;
}
export interface TicketSupportLineInput {
  line: 'l1' | 'l2';
  note?: string;
}
export interface TicketSupportLineResult {
  ok: true;
  supportLine: 'l1' | 'l2';
}
export interface TicketLinkedDevTask {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  boardName: string | null;
  columnName: string | null;
  stage: string | null;
  fixedInVersion: string | null;
  targetVersion: string | null;
  deployedToProdAt: string | null;
}
export interface ObjectTypeTransition {
  id: number;
  fromStatusKey: string | null;
  toStatusKey: string;
  requireComment: boolean;
  allowedRoles: string[] | null;
  allowed: boolean;
}

export interface ObjectTypeTransitionsResponse {
  hasGraph: boolean;
  transitions: ObjectTypeTransition[];
}

export interface RecordDevStatusResult {
  recordId: number;
  objectTypeKey: string;
  tasks: TicketLinkedDevTask[];
  fixedInVersion: string | null;
  waitingTicketCount: number;
}

function scopedTaskRequest<T extends TaskScopeRequest>(body: T): T & TaskScopeRequest {
  return body.taskScope ? body : { ...body, ...taskScopeParams() };
}

export type { Person };

export interface ObjectTypeLite {
  id: number; key: string; name: string; base: string;
  /** Своя иконка типа (имя значка ДС, PascalCase из @/components/icons) — задаётся конструктором типов. */
  icon?: string | null;
}
export interface FieldRow { id: number; key: string; name: string; type: string; options: Record<string, unknown> | null; /** Набор полей в карточке («Общий», «Реквизиты»…). */ set_name?: string; }
/** Исход воронки, помеченный на статусе: успех, проигрыш или ничего. */
export type StatusOutcome = 'won' | 'lost' | null;
export interface StatusRow {
  id: number; key: string; name: string; color: string; active: boolean; is_initial: boolean; wip_limit: number | null; outcome?: StatusOutcome;
  /** Архивный: у записей остаётся, для выбора не предлагается (жучок №116, records/status-pick.ts). */
  archived?: boolean;
}
export interface ObjectType extends ObjectTypeLite {
  fields: FieldRow[]; statuses: StatusRow[];
  /** Может ли смотрящий удалять записи типа; без права — «Поставить на удаление» (жучки №163, №172). */
  canDelete?: boolean;
}
export interface RecordRow {
  id: number; title: string; statusKey: string | null; statusName: string | null; statusColor: string | null;
  teamId: number | null; teamName: string | null;
  data: Record<string, unknown>; assignees: { id: number; name: string; role: string }[];
  startAt: string | null; dueAt: string | null; createdAt: string;
}
// Мета пагинации ленты записи (getRecord отдаёт последние N действий + закреплённые).
/** Размещение записи на доске — см. apps/api/src/dev/record-locations.ts. */
export interface RecordLocation {
  boardId: number;
  boardName: string;
  columnId: number;
  columnName: string | null;
  /** Первичное размещение — им управляется статус записи. */
  isPrimary: boolean;
  projectName: string | null;
}
export interface RecordActionsMeta { total: number; loaded: number; hasMore: boolean; oldestId: number | null; }

/** Payload действия ленты: произвольные поля + реакции + список упомянутых. */
export type ActionPayload = Record<string, unknown> & {
  reactions?: Record<string, number[]>;
  mentions?: number[];
};

/** Действие в ленте записи (как отдаёт api.record(id).actions[]). */
export interface RecordAction {
  id: number;
  type: string;
  direction: 'in' | 'out' | null;
  channel: string | null;
  text: string | null;
  payload: ActionPayload | null;
  authorId: number | null;
  authorName?: string | null;
  createdAt: string;
  parentActionId?: number | null;
  isHidden?: boolean | null;
  isPinned?: boolean | null;
  isDeleted?: boolean | null;
  editedAt?: string | null;
  delivery?: 'queued' | 'sent' | 'failed' | null;
  [key: string]: unknown;
}

export type RecordDetail = RecordFull & { actions: RecordAction[]; actionsMeta?: RecordActionsMeta };

// Полная форма записи, как её отдаёт бэкенд (RECORD_SELECT): RecordRow + связи/типы/
// авторство. Единый источник правды на веб-стороне — раньше та же форма дублировалась
// вручную (FullRecord/TaskRow) и протаскивалась через `as unknown as` из-за расхождения
// с узким RecordRow. record()/records() возвращают именно её.
export interface RecordFull extends RecordRow {
  ticketReply?: { channel: string | null; reason: string | null; sourceActionId?: number };
  readOnlyFieldKeys?: string[];
  objectTypeId: number;
  objectTypeKey: string;
  objectTypeName: string;
  statusId: number | null;
  projectId: number | null;
  counterpartyId: number | null;
  parentId: number | null;
  counterpartyName: string | null;
  projectName: string | null;
  parentTitle: string | null;
  authorId: number | null;
  /** Постановщик: имя, а если его нет в карточке пользователя — логин. */
  authorName: string | null;
  authorLogin: string | null;
  updatedAt: string | null;
  /**
   * До какого времени нужно ответить в текущем статусе (лимит статуса).
   * null — у статуса лимита нет.
   */
  slaDeadlineAt?: string | null;
  /** Обращение: с какого момента предупреждать «скоро срок» (helpdesk/sla.ts); null — не настроено. */
  slaWarningAt?: string | null;
  /** С какого момента запись в текущем статусе (от него считается SLA). */
  statusSince?: string | null;
  /** Срок SLA прошёл — когда об этом уведомили (у ничьего обращения — линию). */
  slaNotifiedAt?: string | null;
  /** Ничьё обращение: когда сообщат руководителям и когда уже сообщили (жучок №208). */
  slaEscalateAt?: string | null;
  slaEscalatedAt?: string | null;
  /** Обращение: когда и кто первым взял его в работу (время реакции = takenAt − createdAt). */
  takenAt?: string | null;
  takenBy?: number | null;
  takenByName?: string | null;
  /** Обращение: человек, с которым идёт переписка; «Контрагент» — его организация. */
  contactId?: number | null;
  contactName?: string | null;
  /** Обращение: с какого момента клиент ждёт ответа (первое неотвеченное входящее); null — не ждёт. */
  clientWaitingSince?: string | null;
  /** NULL — запись активна; иначе — момент попадания в Корзину (см. TrashView). */
  deletedAt: string | null;
  deletedByName?: string | null;
  trashCursorAt?: string;
  /**
   * Где запись лежит на доске (первичное размещение). null — ни на одной.
   * Карточка раньше спрашивала columnId у записи, а сервер его не отдавал:
   * поле «Доска и колонка» всегда показывало «— не на доске —» (жучок №69).
   */
  boardId?: number | null;
  columnId?: number | null;
  /**
   * Все доски, на которых лежит запись, первичная первой (только в карточке —
   * getRecord). Открытая с доски карточка показывает место на ЭТОЙ доске, а
   * не первичное (жучок №79).
   */
  locations?: RecordLocation[];
  /** Видимость проекта и право текущего пользователя менять её. */
  projectVisibility?: ProjectVisibilityInfo | null;
  /**
   * Пометка «На удаление» (0175): кто и когда попросил удалить запись, не имея
   * права удаления. Удаляет её тот, у кого право есть.
   */
  deleteRequestedAt?: string | null;
  deleteRequestedBy?: number | null;
  deleteRequestedByName?: string | null;
  /** Только в карточке: может ли смотрящий удалить запись (право удаления типа). */
  canDelete?: boolean;
  /** Только в карточке: что смотрящему можно делать с записью (жучок №228). */
  rights?: RecordRights;
}

/**
 * Права текущего человека на запись — их считает сервер (record-rights.ts):
 * наблюдатель только читает, задачу меняют администратор, постановщик и
 * исполнитель, удаляют — постановщик и администратор. Карточка прячет
 * недоступное и показывает readOnlyReason вместо кнопок, которые сервер
 * всё равно отклонил бы.
 */
export interface RecordRights {
  edit: boolean;
  changeStatus: boolean;
  delete: boolean;
  requestDelete: boolean;
  comment: boolean;
  addMembers: boolean;
  /** Заводить подзадачу — это правка родителя (GitLab #129). Нет у старых ответов. */
  addChild?: boolean;
  removeOthers: boolean;
  logTime: boolean;
  logTimeForOthers: boolean;
  readOnlyReason: string | null;
}

/* ── Поиск по Filter DSL (POST /api/records/search и /counts) ──────────────────
   Структура фильтра намеренно не типизируется строго: набор операторов задаёт
   сервер (apps/api/src/filter.ts), он же проверяет поля по whitelist. Дублировать
   этот перечень в двух местах — гарантированно рассинхронизировать его. */
export interface FilterItem {
  field: string;
  op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'
    | 'contains' | 'startswith' | 'in' | 'between' | 'is_null' | 'not_null';
  value?: unknown;
}
export interface FilterGroup {
  logic: 'AND' | 'OR';
  items: Array<FilterItem | FilterGroup>;
}
export interface SortItem {
  field: string;
  dir?: 'asc' | 'desc';
}

export interface RecordSearchInput extends TaskScopeRequest {
  objectTypeKey?: string;
  filter?: FilterGroup;
  sort?: SortItem[];
  page?: number;
  /** Сервер ограничивает страницу 200 записями. */
  limit?: number;
  /** false — не считать total (meta.total придёт null). По умолчанию считается. */
  withTotal?: boolean;
}
/**
 * Запись в списке. Форма та же, что у RecordFull, но `data` приходит без
 * тяжёлых полей импорта (описание из Planfix и его спутники) — сервер помечает
 * это флагом `dataTrimmed`. Нужны эти поля — берите карточку через record().
 */
export interface RecordListItem extends RecordFull {
  dataTrimmed?: true;
}

export interface RecordSearchResult {
  data: RecordListItem[];
  /** total = null, если его не просили (withTotal: false). */
  meta: { total: number | null; page: number; limit: number };
}

export interface RecordCountsInput extends TaskScopeRequest {
  objectTypeKey?: string;
  /** Общий фильтр поверх всех корзин (например, фильтр левого меню). */
  filter?: FilterGroup;
  /** Имя папки → её фильтр. Максимум 20 корзин за запрос. */
  buckets: Record<string, FilterGroup>;
}
export interface RecordCountsResult {
  counts: Record<string, number>;
  total: number;
}

// --- статистика заполнения полей типа объекта (GET /api/object-types/:key/field-stats) ---
// percent — доля заполненных записей (0..100); total — всего записей типа.
export interface FieldStatRow {
  key: string;
  name: string;
  filled: number;
  total: number;
  percent: number;
}
export interface FieldStats {
  total: number;
  fields: FieldStatRow[];
}

// --- массовые операции над записями (POST /api/records/batch) ---
// Каждый элемент `results` — итог одной операции (частичный успех по элементам).
export type BatchOp = 'status' | 'delete' | 'update' | 'create';
export interface BatchOpResult {
  op: BatchOp;
  ok: boolean;
  id?: number;
  error?: string;
  /** Машинный код отказа: open_children — у записи открытые подзадачи. */
  code?: string;
}
export interface BatchResult {
  total: number;
  ok: number;
  failed: number;
  results: BatchOpResult[];
}
// Тело batch-запроса: набор операций (любые подмножества). silent — без событий/уведомлений.
export interface BatchInput {
  /**
   * closeChildren — согласие закрыть и открытые подзадачи строки (жучок №226);
   * cascadeFrom — подзадачу закрывают вместе с этим родителем: след в её ленте (GitLab #116).
   */
  status?: { id: number; statusKey: string; closeChildren?: boolean; cascadeFrom?: number; returnReason?: TaskReturnReason; returnNote?: string }[];
  delete?: number[];
  /** Поставить «На удаление» — без права удаления типа. */
  requestDelete?: number[];
  update?: { id: number; patch: Record<string, unknown> }[];
  silent?: boolean;
}

// --- связи записей (зависимости задач) ---
// kind: 'rel' — обычная связь, 'depends' — зависит от, 'blocks' — блокирует.
/** «duplicate» ставит раздел «Разработка»; общая форма связей его показывает, но не создаёт. */
export type RecordLinkKind = 'rel' | 'depends' | 'blocks' | 'duplicate';

// Ребро графа связей между записями одного типа (для оверлея Ганта).
export interface GanttLink {
  id: number;
  fromId: number;
  toId: number;
  kind: RecordLinkKind;
}

// Связь в контексте конкретной записи (с раскрытой стороной-партнёром).
export interface RecordLink {
  id: number;
  fromId: number;
  toId: number;
  kind: RecordLinkKind;
  otherId: number;
  dir: 'out' | 'in';
  otherTitle: string;
  otherTypeKey: string;
  /** Название типа («Задача», «Сделка»): ключ «task» человеку ничего не говорит. */
  otherTypeName?: string | null;
  otherStatusKey: string | null;
  otherStatusName: string | null;
  /** Открыта ли явно связанная запись с учётом статуса и дублей. */
  otherOpen?: boolean;
  /**
   * Производная связь: держится полем записи (контрагент, проект, родитель),
   * а не record_links. Подпись показывается вместо вида связи, удалить нельзя.
   */
  derivedAs?: string;
}
// --- граф структуры контрагента (Company-граф) ---
// Узел графа: сам контакт (self), родитель, дочерние записи, сделки, связанные.
/** Записи, ссылающиеся на данную: контрагент у, дочерние, в проекте, связи. */
export interface RecordDependentGroup {
  relation: 'counterparty' | 'parent' | 'project' | 'link';
  typeKey: string;
  typeName: string;
  count: number;
  samples: Array<{ id: number; title: string }>;
}
export interface RecordDependents { total: number; groups: RecordDependentGroup[] }

export type GraphNodeKind = 'self' | 'parent' | 'child' | 'deal' | 'linked';
export interface GraphNode {
  id: number;
  title: string;
  objectTypeKey: string;
  statusName: string | null;
  kind: GraphNodeKind;
}
// Ребро: from→to; kind — 'parent'/'child'/'counterparty'/'rel'/'depends'/'blocks'.
export interface GraphEdge { from: number; to: number; kind: string; }
export interface ContactGraph { nodes: GraphNode[]; edges: GraphEdge[]; }

export interface TeamRow { id: number; name: string; isDefault: boolean; memberCount: number; }
export interface TeamMember { id: number; name: string; }

// Права доступа по типу объекта: матрица «роль × действие».
// Владелец (owner) всегда имеет полный доступ; настраиваются роли admin и member.
// rowScope — видимость записей роли (row-level): 'all' | 'own' | 'team'.
export type RowScope = 'all' | 'own' | 'team';
export interface ObjectPermission {
  role: 'admin' | 'member';
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  rowScope: RowScope;
}

// Field-level права: видимость/редактируемость поля типа объекта для роли.
export interface FieldPermission {
  fieldKey: string;
  role: 'admin' | 'member';
  canView: boolean;
  canEdit: boolean;
}

// Справочники (управляемые списки значений).
export interface Directory { id: number; name: string; valueCount: number; }
export interface DirectoryValue { id: number; value: string; color: string | null; position: number; }
export interface DirectoryDetail { id: number; name: string; values: DirectoryValue[]; }

// Сохранённый фильтр («планировщик» Planfix): набор условий + предпочитаемое представление.
export interface SavedView {
  id: number;
  name: string;
  objectTypeKey: string;
  conditions: Record<string, unknown>;
  view: string | null;
}

export interface FunnelStage {
  statusKey: string; statusName: string; color: string; count: number; sum: number;
  /** Активность из набора статусов. Старые ответы могут не содержать поле. */
  active?: boolean;
  /** Без доступа к сумме или вероятности оба поля отсутствуют. */
  forecast?: number | null;
  withoutProbability?: number;
  /** Из них с заполненной суммой. */
  withAmount?: number;
  /** Исход стадии: 'won' | 'lost' | null — по нему считается конверсия. */
  outcome?: 'won' | 'lost' | null;
}
export interface FunnelSource { source: string; count: number; sum: number; }
/** planfix — имя из Planfix без учётной записи (жучок №136). */
export interface FunnelOwner { userId: number | null; name: string; planfix?: boolean; count: number; sum: number; }
export interface Funnel {
  byStatus: FunnelStage[];
  bySource: FunnelSource[];
  byOwner: FunnelOwner[];
  total: { count: number; sum: number };
  /** Сумма незакрытых стадий — её и подписывают «Пайплайн». */
  pipelineSum: number;
  /** Средний чек — по сделкам с суммой; withAmount говорит, скольким. */
  avg: number;
  withAmount?: number;
  wonSum: number; lostSum: number;
  /** Доля выигранных среди закрытых; null — не закрылось ни одной сделки. */
  conversion: number | null;
}

export interface SearchHit {
  id: number; title: string; objectTypeKey: string; objectTypeName: string;
  statusName: string | null; statusColor: string | null; matchedIn: 'title' | 'fields' | 'feed';
  rank: number;
  /** Номер, дата и вид договора — чтобы различать одинаковые названия. */
  detail?: string | null;
  /** Запись поставлена «На удаление» — показываем с пометкой (жучок №211, п. 5). */
  deleteRequested?: boolean;
}
/** Статья вики в «Поиске везде»: своё пространство id, поэтому отдельным списком. */
export interface WikiHit {
  id: number;
  title: string;
  kind: 'page' | 'folder';
  matchedIn: 'title' | 'text';
  space?: 'wiki' | 'helpdesk';
  snippet?: string | null;
}
// Пагинация сквозного поиска (tsvector+GIN, см. apps/api/src/search.ts): total —
// для «показать ещё», как у RecordSearchResult.
export interface SearchPage { data: SearchHit[]; meta: { total: number; page: number; limit: number } }
/** Своя встреча календаря в «Поиске везде» (жучок №151). */
export interface EventHit { id: number; title: string; startAt: string; allDay: boolean; location: string | null; }
/** Ответ /api/search: страница записей + статьи вики и встречи целиком (встречи — с первой страницей). */
export interface SearchResult { records: SearchPage; wiki: WikiHit[]; events?: EventHit[]; }
// Учёт времени по записи: запись о затраченных минутах и сводка с разбивкой по пользователям.
export interface TimeEntry {
  id: number;
  recordId: number;
  userId: number;
  userName: string;
  /** kind автора записи: 'agent' — время агента, показывается значком. */
  userKind?: string;
  minutes: number;
  note: string;
  /** День, за который засчитаны часы; может отличаться от дня ввода. */
  spentOn: string | null;
  createdAt: string;
  /** Кто внёс запись (может отличаться от того, чьё время). */
  createdBy?: number | null;
  /** Вправе ли смотрящий исправить и удалить запись (жучок №232). */
  canEdit?: boolean;
}
export interface TimeSummary {
  entries: TimeEntry[];
  totalMinutes: number;
  /** Может ли смотрящий вносить время за коллегу (жучок №227). */
  canLogForOthers?: boolean;
  byUser: { userId: number; name: string; kind?: string; minutes: number }[];
}
// Расход токенов агентом: заход работы над записью.
export interface AgentUsageEntry {
  id: number;
  agentId: number;
  agentName: string;
  agentLogin: string;
  tokensIn: number;
  tokensOut: number;
  /** Чтение кэша — отдельно: оно дешевле и говорит о размере контекста. */
  tokensCached: number;
  model: string;
  note: string;
  createdAt: string;
}
export interface AgentUsageSummary {
  entries: AgentUsageEntry[];
  totalEntries?: number;
  totalIn: number;
  totalOut: number;
  totalCached: number;
  byAgent: {
    agentId: number; name: string; login: string; tokensIn: number; tokensOut: number; tokensCached: number;
  }[];
}
/** Ссылка на код в записи: и от вебхука GitLab, и приложенная руками. */
/**
 * Коммит задачи (git_links, GitLab #163). Адрес собран сервером из настройки
 * репозитория — в записи он не хранится.
 */
export interface CommitRef {
  /** Короткий хеш для показа. */
  sha: string;
  fullSha?: string;
  url: string | null;
  title: string;
  author: string | null;
  /** Кто работал: коммит подписан человеком, а код мог писать агент. */
  agent?: string | null;
  source?: 'webhook' | 'manual' | 'agent' | 'migration';
  repo?: string;
  /** Коммит уже в основной ветке. */
  landed?: boolean;
  /** Перенос не нашёл коммит в живом репозитории (#167). */
  missing?: boolean;
  at?: string;
}
export interface GitMrRef {
  iid: number;
  url: string;
  title: string;
  state: 'opened' | 'draft' | 'merged' | 'closed' | null;
  targetBranch: string | null;
  repo: string;
  at: string;
}
export interface GitBranchRef { name: string; url: string; repo: string; at: string }
export interface GitPipelineRef { id: number; status: string; ref: string; sha: string; url: string; at: string }
export interface GitDeliveryRef {
  environment: string;
  stage: string;
  /** Этап схемы выкладки проекта; нет — схемы нет или окружение в неё не входит (GitLab #383). */
  stageId?: number | null;
  repo?: string;
  sha: string | null;
  url: string | null;
  deployedAt: string | null;
  failedSha: string | null;
  failedAt: string | null;
  failedLast: boolean;
}
/** Всё о коде задачи — панель «Разработка» (GitLab #166). */
export interface RecordGit {
  commits: CommitRef[];
  mrs: GitMrRef[];
  branches: GitBranchRef[];
  pipeline?: GitPipelineRef | null;
  deliveries?: GitDeliveryRef[];
  /** Где код проекта задачи: 'none' — проект без кода, null — не указано (GitLab #360). */
  projectCodeMode?: 'gitlab' | 'external' | 'none' | null;
  /** Ключ задач проекта задачи; null или нет поля — общий AVA (GitLab #372). */
  projectTaskKey?: string | null;
  /** Схема выкладки проекта задачи; null или нет поля — схемы нет (GitLab #383). */
  deployScheme?: DeployScheme | null;
  /** Продукт, у которого проект взял схему; null или нет поля — схема своя или её нет (GitLab #386). */
  deploySchemeProduct?: { id: number; title: string } | null;
  /** Работа объявлена законченной: влит закрывающий MR или есть коммит с «fixes», открытых закрывающих MR нет. */
  workFinished?: boolean;
  /** Доехал ли код до последнего этапа схемы; null или нет поля — схемы нет или у задачи нет кода (GitLab #384). */
  release?: ReleaseState | null;
}
/** Основание для «Готово»: где код задачи относительно последнего этапа схемы выкладки. */
export interface ReleaseState {
  stage: string;
  kind: 'test' | 'preprod' | 'prod';
  /** Весь код задачи на последнем этапе. */
  live: boolean;
  /** Код там, и работа объявлена законченной: задачу можно закрыть. */
  ready: boolean;
  since: string | null;
  /** Докуда дошёл код, если ещё не там; null — никуда не выложен. */
  reached: string | null;
}
/** Репозиторий кода — «Настройки → Интеграции → Репозитории Git» (GitLab #162). */
export interface GitRepoSetting {
  id: number;
  provider: 'gitlab' | 'github' | 'gitverse' | 'other';
  baseUrl: string;
  projectPath: string;
  externalId: number | null;
  defaultBranch: string | null;
  title: string;
  isPrimary: boolean;
  hasSigningSecret: boolean;
  hasToken: boolean;
}
export interface GitEventRow {
  id: number;
  repo: string | null;
  kind: string;
  name: string;
  receivedAt: string;
  appliedAt: string | null;
  attempts: number;
  error: string | null;
  result: unknown;
}
// Уведомление (колокольчик): событие по записи, адресованное текущему пользователю.
export interface Notification {
  id: number;
  type: string;
  text: string;
  recordId: number | null;
  recordTitle: string | null;
  read: boolean;
  createdAt: string;
}
// Сводка (дайджест) непрочитанных: группы по типу + общий счётчик.
export interface NotificationDigestGroup {
  type: string;
  count: number;
  lastAt: string;
}
export interface NotificationDigest {
  groups: NotificationDigestGroup[];
  total: number;
}
export type NotificationEmailStatus = 'unavailable' | 'missing' | 'unverified' | 'pending' | 'verified';
export interface NotificationChannelSelection {
  inApp: boolean;
  telegram: boolean;
  browser?: boolean;
  email?: boolean;
}
export interface NotificationPrefs {
  emailStatus?: NotificationEmailStatus;
  mutedTypes: string[];
  digestEnabled: boolean;
  channels?: Record<string, NotificationChannelSelection>;
  digestTime?: string;
  digestDays?: number[];
}
export type NotificationPrefsPatch = Partial<Omit<NotificationPrefs, 'emailStatus'>>;
// Элемент общей хроники аккаунта (Planfix «Действия/Хроника»).
export interface ChronicleItem {
  actionId: number;
  recordId: number;
  recordTitle: string;
  objectTypeKey: string;
  type: string;
  direction: 'in' | 'out' | null;
  channel: string | null;
  text: string | null;
  authorId: number | null;
  authorName: string | null;
  createdAt: string;
  /** Подробность события: «Новая → Выполнена» или перечень изменённых полей. */
  details?: string | null;
}
/** Параметры запроса хроники: все фильтры панели считает сервер. */
export interface ChronicleQuery {
  limit?: number;
  periodDays?: number | null;
  /** Ключи групп событий (CHRONICLE_EVENT_GROUPS). */
  eventGroups?: readonly string[];
  /** Ключи типов объектов. */
  objectTypes?: readonly string[];
  authorId?: number | null;
  q?: string;
}

/** Лента плюс счётчики для панели фильтров. */
export interface ChronicleResult {
  items: ChronicleItem[];
  /** Сколько событий подходит под фильтры целиком, а не только на странице. */
  total: number;
  /** Счётчики по record_actions.type без учёта фильтра по типам событий. */
  typeCounts: Record<string, number>;
  /** Счётчики по типам объектов без учёта фильтра по типам объектов. */
  objectTypeCounts: Record<string, number>;
  /** Страница обрезана лимитом — подходящих событий больше, чем отдано. */
  truncated: boolean;
}
export interface MailParty { name: string | null; email: string }
export interface ContactHistoryRecord { kind: 'record'; id: number; title: string; objectTypeKey: string; statusName: string | null; createdAt: string; dueAt: string | null }
export interface ContactHistoryAction {
  kind: 'action'; id: number; recordId: number; recordTitle: string; type: string; text: string | null;
  channel: string | null; direction: string | null; createdAt: string;
  /** Сотрудник: автор действия или владелец ящика, где лежит письмо. */
  userId?: number | null; userName?: string | null;
  messageId?: number; subject?: string;
  /** Письмо из своего ящика открывается в «Почте»; письмо коллеги читают в ленте. */
  mine?: boolean; mailbox?: string;
  fromName?: string | null; fromEmail?: string; to?: MailParty[]; cc?: MailParty[]; attachments?: number;
  /** Запись разговора у звонка: не велась, ещё не получена, получена, не удалось получить, удалена по сроку. */
  recording?: 'none' | 'pending' | 'stored' | 'failed' | 'expired';
  /** Привязка к договору или сделке: null — её нет; у событий не-общения поля нет. */
  link?: CommunicationLink | null;
}
export interface CommunicationLink {
  state: 'linked' | 'unclear'; rule: 'auto' | 'thread' | 'manual';
  recordId: number | null; recordTitle: string | null; recordTypeKey: string | null;
  /** Привязано к записи, которая вам недоступна. */
  hidden: boolean;
  decidedById: number | null; decidedByName: string | null; decidedAt: string;
}
/** Факт, на котором стоит утверждение сводки: событие ленты, обращение или счёт. */
export interface SummaryFact {
  ref: string; kind: 'mail' | 'message' | 'call' | 'comment' | 'ticket' | 'invoice' | 'record';
  recordId: number | null; messageId: number | null; mine: boolean; title: string; date: string | null; text: string;
  /** Кто сказал: 'out' — мы, 'in' — клиент, null — не реплика. */
  direction: 'in' | 'out' | null;
}
export interface SummaryPoint { text: string; sources: string[] }
export interface ClientSummary {
  points: SummaryPoint[]; promises: SummaryPoint[]; nextStep: SummaryPoint | null;
  facts: SummaryFact[];
  /** true — выводы сделал ИИ; false — показаны только сами события. */
  ai: boolean; note: string | null;
}
export interface LinkCandidate { id: number; title: string; typeKey: string; statusName: string | null }
export interface LinkHistoryEntry {
  fromTitle: string | null; toTitle: string | null; state: 'linked' | 'unclear'; rule: 'auto' | 'thread' | 'manual';
  decidedByName: string | null; decidedAt: string;
}
export type LinkSourceKind = 'email' | 'action';
export type ContactHistoryItem = ContactHistoryRecord | ContactHistoryAction;
export interface ContactHistory {
  records: ContactHistoryRecord[];
  actions: ContactHistoryAction[];
  items: ContactHistoryItem[];
}
export interface ContactMailFile { id: number; filename: string; mimeType: string | null; sizeBytes: number | null }
export interface ContactMailMessage extends ContactHistoryAction { messageId: number; files: ContactMailFile[] }

// --- история изменений записи (аудит) ---
// kind='field' → массив `changes` (поле было→стало); old/new могут быть
// строкой/числом/объектом (композитное поле).
// kind='status' → fromName/toName (имена статусов, могут быть null).
// kind='move'   → fromTypeKey/toTypeKey (ключи типов объектов).
export interface RecordHistoryChange {
  key: string;
  label: string;
  old: unknown;
  new: unknown;
  /** Пояснение источника, напр. «взят из спринта «Октябрь»» (№60681). */
  note?: string;
}
/** Тег из справочника: имя, цвет и сколько записей его носят. */
export interface Tag {
  id: number;
  name: string;
  color: string | null;
  usage: number;
}

export interface RecordHistoryEntry {
  id: number;
  /** attachment, page, child — готовая строка в text (жучки №176, №180). */
  kind: 'field' | 'status' | 'move' | 'assignee' | 'merge' | 'board' | 'attachment' | 'page' | 'child' | 'trash' | 'delete_request' | 'blocker' | 'project_roles';
  authorId: number | null;
  authorName: string | null;
  createdAt: string;
  changes?: RecordHistoryChange[];
  /** Для kind='assignee' и 'merge': «назначен исполнитель: Пётр», «присоединил запись #12» — строка уже готова. */
  text?: string | null;
  fromName?: string | null;
  toName?: string | null;
  fromTypeKey?: string;
  toTypeKey?: string;
}

// --- раздел «Обзор» (аналитический дашборд) ---
export interface OverviewKpi {
  key: string;
  label: string;
  /** null — считать нечего (за период не было базы расчёта). */
  value: number | null;
  prevValue: number | null;    // значение за предыдущий период равной длины (для дельты)
  format: 'number' | 'money' | 'percent';
  invertDelta?: boolean;       // для «Просрочено»: рост = плохо (красный)
  /** На чём посчитано: «сумма указана у 3 из 116 открытых». */
  note?: string;
}
export interface OverviewDeadline {
  id: number; title: string; objectTypeKey: string; dueAt: string; statusName: string | null;
}
export interface OverviewTopOwner { userId: number | null; name: string; wonSum: number; count: number; }
export interface OverviewTopDeal { id: number; title: string; amount: number | null; statusName: string | null; }
export type OverviewList = 'pipeline' | 'conversion' | 'stage' | 'wonDeals' | 'topDeals' | 'deadlines' | 'todayTasks' | 'overdueTasks' | 'myDeals';

export interface OverviewRow {
  id: number;
  title: string;
  statusName: string | null;
  statusColor: string | null;
  dueAt: string | null;
  createdAt: string;
  outcome: 'won' | 'lost' | null;
  data: { amount?: number };
}

export interface OverviewPage {
  rows: OverviewRow[];
  total: number;
  /** null — суммы стадии не заполнены. У скрытого поля ключ отсутствует. */
  sum?: number | null;
  conversion?: { won: number; lost: number; percent: number | null };
}

export type OverviewDayList = 'todayTasks' | 'overdueTasks' | 'myDeals';
export interface OverviewFilter {
  kind: OverviewList;
  stage?: string;
  ownerId?: number;
  ownerName?: string;
  period: OverviewPeriod;
  scope: OverviewScope;
  teamId?: number | null;
}
export interface OverviewData {
  window?: { dateFrom: string; dateTo: string; timeZone?: string };
  kpis: OverviewKpi[];
  myDay: Record<OverviewDayList, OverviewRow[]> & { totals?: Record<OverviewDayList, number> };
  upcomingDeadlines: OverviewDeadline[];
  topOwners: OverviewTopOwner[];
  topDeals: OverviewTopDeal[];
}

// вложения, привязанные к записи (перенесённые из писем)
export interface ImagePoint { attachmentId: number; version: number; x: number; y: number }
export interface ImageComments {
  canComment: boolean;
  internal: boolean;
  comments: { id: number; author: string | null; text: string; point: ImagePoint; isHidden: boolean }[];
}

export type OfficePreview =
  | { kind: 'docx'; text: string; truncated: boolean }
  | { kind: 'xlsx'; sheet: string; rows: { number: number; cells: string[] }[]; truncated: boolean };

export interface RecordAttachment {
  version?: number;
  versionBy?: number | null;
  canRevise?: boolean;
  isHidden?: boolean;
  isDraft?: boolean;
  id: number;
  filename: string;
  mimeType: string | null;
  size: number;
  createdAt: string;
  hasContent: boolean;        // содержимое лежит в хранилище (можно скачать)
  source: string | null;      // откуда файл: 'planfix' | 'email' | 'upload'
  extracted: ContractFacts | null;  // что распознали в документе
  /** Контрольная сумма содержимого: по ней узнаём повторную загрузку того же файла. */
  sha256?: string | null;
  /** Кто приложил из карточки (0155); у писем и Planfix — null. */
  uploadedBy?: number | null;
  uploadedByName?: string | null;
}

// Распознанное в документе договора. Пустые поля означают «в тексте не нашлось».
export interface ContractFacts {
  number: string | null;
  signedAt: string | null;
  startAt: string | null;
  endAt: string | null;
  kind: string | null;
  subject: string | null;
  items: string[];
  evidence: Record<string, string>;
}

// --- метки данных (Data Tags): конфигурируемые таблицы данных у записей ---
export interface DataTagField {
  key: string;
  label?: string;
  type: string;
  options?: Record<string, unknown>;
  required?: boolean;
}
export type DataTagSummaryFn = 'sum' | 'avg' | 'min' | 'max' | 'count';
export interface DataTagSummarySpec {
  fn: DataTagSummaryFn;
  field?: string;
  where?: Record<string, unknown>;
}
export type DataTagSummaryConfig = Record<string, DataTagSummarySpec>;
export interface DataTag {
  id: number;
  key: string;
  name: string;
  color: string | null;
  icon: string | null;
  appliesTo: string[];          // ключи типов объектов; пусто = ко всем
  fields: DataTagField[];
  summaryConfig: DataTagSummaryConfig;
  isActive: boolean;
}
export interface DataTagEntry {
  id: number;
  dataTagId: number;
  recordId: number;
  actionId: number | null;
  values: Record<string, unknown>;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}
export interface DataTagInput {
  name: string;
  color?: string;
  icon?: string;
  appliesTo?: string[];
  fields?: DataTagField[];
  summaryConfig?: DataTagSummaryConfig;
}
// строки данных + сводки записи: summaries = { [data_tags.key]: { [summaryKey]: number } }
export interface RecordDataTags {
  entries: DataTagEntry[];
  summaries: Record<string, Record<string, number>>;
}

// --- модуль «Документы»: шаблоны + сгенерированные версии у записей ---
// Формат тела/содержимого документа (определяет рендер и расширение файла).
// 'docx' — документ-файл Word (договор окна сделки): content у него — только
// текст для просмотра, сам файл — вложение attachmentId. Без этого значения
// скачивание такого документа давало файл «.undefined» (аудит 16.10.2026).
export type DocumentFormat = 'text' | 'markdown' | 'html' | 'docx';

// Шаблон документа (account-level). objectTypeKey=null → применим к любому типу.
export interface DocumentTemplate {
  id: number;
  name: string;
  objectTypeKey: string | null;
  body: string;
  format: DocumentFormat;
  isActive: boolean;
  createdAt: string;
}
export interface DocumentTemplateInput {
  name: string;
  objectTypeKey?: string | null;
  body?: string;
  format?: DocumentFormat;
}
export type DocumentTemplatePatch = Partial<DocumentTemplateInput> & { isActive?: boolean };

// Сгенерированный документ — версия, привязанная к записи (плейсхолдеры подставлены бэком).
export interface GeneratedDocument {
  id: number;
  recordId: number;
  templateId: number;
  name: string;
  content: string;
  format: DocumentFormat;
  /** Вложение с файлом документа (Word); null — документ текстовый. */
  attachmentId?: number | null;
  createdAt: string;
}

// --- импорт/экспорт записей в CSV ---
// Результат одной строки импорта: ok=true → создано (id при реальном импорте);
// ok=false → строка отклонена с текстом ошибки.
export interface ImportRowResult {
  row: number;
  ok: boolean;
  id?: number;
  error?: string;
}
// Сводка импорта: распознанные/игнорированные колонки, счётчики, построчные результаты.
// dryRun=true → проверка без создания записей.
export interface ImportResult {
  total: number;
  created: number;
  failed: number;
  columns: { title: boolean; status: boolean; fields: string[]; ignored: string[] };
  results: ImportRowResult[];
  dryRun: boolean;
}

// Заявка на регистрацию (POST /api/auth/signup-request): открытый signup закрыт,
// доступ выдаёт администратор, одобряя заявку с назначением роли.
export interface SignupRequestBody {
  login: string;
  password: string;
  name: string;
  surname?: string;
  email?: string;
  comment?: string;
}

// Багрепорт кнопки-жучка: скриншот + описание + автодиагностика браузера.
export interface BugReportInput {
  intake?: { steps: string; expected: string; dueAt: string };
  description: string;
  diagnostics: Record<string, unknown>;
  screenshot?: string; // data:image/jpeg;base64,…
}

// Строка консоли багов (скриншот отдельным запросом — в списке только флаг).
export interface BugReport {
  id: number;
  status: 'open' | 'resolved';
  description: string;
  diagnostics: Record<string, unknown>;
  hasScreenshot: boolean;
  reporterId: number;
  reporterName: string;
  assigneeId: number | null;
  assigneeName: string | null;
  resolutionComment: string | null;
  createdAt: string;
  resolvedAt: string | null;
  /** Приложено руками (сверх автоснимка) и реплик в переписке. */
  fileCount: number;
  commentCount: number;
}

/** Вложение репорта: снимок или файл, приложенный человеком. */
export interface BugReportFile {
  id: number;
  filename: string;
  mime: string;
  size: number;
  isImage: boolean;
  isVideo?: boolean;
  url: string;
  authorName: string | null;
  createdAt: string;
}

export interface BugCaptureTokenItem {
  id: number;
  name: string;
  tokenPrefix: string;
  allowedOrigins: string[];
  expiresAt: string;
  defaultProjectId: number | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/** Реплика в разборе репорта. */
export interface BugReportComment {
  id: number;
  text: string;
  authorId: number;
  authorName: string;
  createdAt: string;
}

// ─── «Что нового» (apps/api/src/changelog) ───────────────────────────────────
export interface WhatsNewEntry {
  slug: string;
  section: string;
  kind: 'new' | 'fix';
  text: string;
  deployedAt: string;
  /** Версия, в которую вошла запись; null — обновление после текущей версии. */
  version: string | null;
}
export interface WhatsNewRelease {
  version: string;
  releasedAt: string;
}
export interface WhatsNewState {
  /** Момент, по который показано всё: вернуть в markSeen. */
  asOf: string;
  current: WhatsNewRelease | null;
  newReleases: WhatsNewRelease[];
  entries: WhatsNewEntry[];
  autoOpen: boolean;
}
export interface ChangelogHistory {
  current: WhatsNewRelease | null;
  releases: (WhatsNewRelease & { entries: WhatsNewEntry[] })[];
  pending: WhatsNewEntry[];
}

export const api = {
  changelog: {
    unseen: () => req<WhatsNewState>('/api/changelog/unseen'),
    history: () => req<ChangelogHistory>('/api/changelog'),
    markSeen: (asOf: string, shown: boolean) =>
      req<{ ok: true }>('/api/changelog/seen', { method: 'POST', body: JSON.stringify({ asOf, shown }) }),
  },
  helpdeskKnowledge: {
    access: () => req<HelpdeskKnowledgeAccess>('/api/helpdesk/knowledge/access'),
    updateAccess: (teamIds: number[]) => req<HelpdeskKnowledgeAccess>('/api/helpdesk/knowledge/access', {
      method: 'PUT', body: JSON.stringify({ teamIds }),
    }),
    search: (query: string, opts?: { source?: 'kb' | 'ticket_drawer' | 'ticket_suggest' | 'ai' | 'mcp'; ticketId?: number }) => {
      const sp = new URLSearchParams({ q: query });
      if (opts?.source) sp.set('source', opts.source);
      if (opts?.ticketId != null) sp.set('ticketId', String(opts.ticketId));
      return req<HelpdeskKnowledgeHit[]>(`/api/helpdesk/knowledge/search?${sp.toString()}`);
    },
  },
  // Заявка на регистрацию. Публичный роут, токена и авто-логина нет: доступ
  // появится после одобрения администратором (auth.submitSignupRequest).
  signupRequest: (body: SignupRequestBody) =>
    req<{ ok: boolean }>('/api/auth/signup-request', { method: 'POST', body: JSON.stringify(body) }),
  // Багрепорты жучка: отправка — любой сотрудник; консоль — owner/admin/ответственный.
  createBugReport: (body: BugReportInput) =>
    req<{ id: number; taskId?: number }>('/api/bug-reports', { method: 'POST', body: JSON.stringify(body) }),
  bugReports: (status: 'open' | 'resolved' | 'all') =>
    req<BugReport[]>(`/api/bug-reports?status=${status}`),
  patchBugReport: (id: number, patch: { status?: 'open' | 'resolved'; assigneeId?: number; resolutionComment?: string }) =>
    req<{ ok: boolean }>(`/api/bug-reports/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  bugAssignee: () => req<{ userId: number | null }>('/api/bug-reports/assignee'),
  setBugAssignee: (userId: number) =>
    req<{ userId: number }>('/api/bug-reports/assignee', { method: 'PUT', body: JSON.stringify({ userId }) }),
  /** Свои репорты — их видит и тот, кому консоль недоступна. */
  myBugReports: () => req<BugReport[]>('/api/bug-reports/mine'),
  bugReportFiles: (id: number) => req<BugReportFile[]>(`/api/bug-reports/${id}/files`),
  /** Вложение репорта: сырые байты, имя — в адресе (как у картинок записи). */
  uploadBugReportFile: async (id: number, file: File): Promise<BugReportFile> => {
    const r = await fetch(`/api/bug-reports/${id}/files?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
      },
      body: file,
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error || t('Не удалось приложить файл'));
    }
    return r.json();
  },
  /** Убрать вложение из репорта: потолок в 10 файлов иначе стал бы тупиком. */
  deleteBugReportFile: (reportId: number, fileId: number) =>
    req<{ ok: true }>(`/api/bug-reports/${reportId}/files/${fileId}`, { method: 'DELETE' }),
  bugReportComments: (id: number) => req<BugReportComment[]>(`/api/bug-reports/${id}/comments`),
  addBugReportComment: (id: number, text: string) =>
    req<BugReportComment>(`/api/bug-reports/${id}/comments`, {
      method: 'POST', body: JSON.stringify({ text }),
    }),
  bugCaptureTokens: () => req<{ items: BugCaptureTokenItem[]; standAccount: boolean }>('/api/bug-capture/tokens'),
  createBugCaptureToken: (body: { name: string; allowedOrigins: string[]; defaultProjectId?: number | null }) =>
    req<{ token: string; item: BugCaptureTokenItem }>('/api/bug-capture/tokens', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeBugCaptureToken: (id: number) =>
    req<{ ok: true }>(`/api/bug-capture/tokens/${id}`, { method: 'DELETE' }),
  objectTypes: () => req<ObjectTypeLite[]>('/api/object-types'),
  /** Стартовые данные одним запросом: типы, команды и фильтры активного раздела. */
  bootstrap: (type?: string) =>
    req<{ objectTypes: ObjectTypeLite[]; teams: TeamRow[]; views: SavedView[] }>(
      `/api/bootstrap${type ? `?type=${encodeURIComponent(type)}` : ''}`,
    ),
  objectType: (key: string) => req<ObjectType>(`/api/object-types/${key}`),
  objectTypeTransitions: (key: string) =>
    req<ObjectTypeTransitionsResponse>(`/api/object-types/${encodeURIComponent(key)}/transitions`),
  // Статистика заполнения полей типа (owner/admin): на каждое поле — filled/total/percent.
  fieldStats: (type: string) => req<FieldStats>(`/api/object-types/${type}/field-stats`),
  records: (type: string, teamId?: number | null, opts?: { limit?: number; before?: number }) => {
    const qs = new URLSearchParams({ type, ...Object.fromEntries(new URLSearchParams(taskScopeQuery())) });
    if (teamId != null) qs.set('team', String(teamId));
    if (opts?.limit != null) qs.set('limit', String(opts.limit));
    if (opts?.before != null) qs.set('before', String(opts.before));
    return req<RecordListItem[]>(`/api/records?${qs.toString()}`);
  },
  // Поиск по Filter DSL: серверные фильтр, сортировка и пагинация с общим total.
  // Предпочтителен перед records() везде, где выборка не «все записи типа»:
  // records() отдаёт первые N строк, и любой счётчик поверх них врёт на большой базе.
  /**
   * Взять обращение из общей очереди (helpdesk/routes.ts): исполнителем
   * становится тот, кто взял, время реакции считает сервер. Если обращение
   * уже взял другой — ошибка с его именем.
   */
  takeTicket: (id: number) =>
    req<{ reactionSeconds: number | null; alreadyTaken: boolean; statusKey: string | null; statusName: string | null;
      statusWarning: string | null }>(`/api/records/${id}/take`, { method: 'POST' }),
  /**
   * «Спам»: закрыть обращение, и письма его отправителя (основной домен, у
   * бесплатной почты — адрес) больше не станут обращениями (helpdesk/spam.ts).
   */
  markTicketSpam: (id: number) =>
    req<{ recordId: number; alreadySpam: boolean; sender: string | null }>(`/api/records/${id}/spam`, { method: 'POST' }),
  /** Эскалация обращения в Разработку → Разбор: создаёт Dev-задачу и связывает с обращением. */
  escalateTicketToDev: (recordId: number, payload: EscalateTicketToDevInput) =>
    req<EscalateTicketToDevResult>(`/api/records/${recordId}/escalate-dev`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  /** Перевод обращения между 1-й и 2-й линией техподдержки. */
  setTicketSupportLine: (recordId: number, payload: TicketSupportLineInput) =>
    req<TicketSupportLineResult>(`/api/records/${recordId}/support-line`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  searchRecords: (body: RecordSearchInput) =>
    req<RecordSearchResult>('/api/records/search', { method: 'POST', body: JSON.stringify(scopedTaskRequest(body)) }),
  // Счётчики папок одним запросом. Ключи ответа — те же, что у buckets.
  recordCounts: (body: RecordCountsInput) =>
    req<RecordCountsResult>('/api/records/counts', { method: 'POST', body: JSON.stringify(scopedTaskRequest(body)) }),
  record: (id: number) => req<RecordDetail>(`/api/records/${id}`),
  // Догрузка более ранних действий ленты (пагинация карточки).
  recordActions: (id: number, before: number, limit?: number) =>
    req<{ actions: RecordAction[]; hasMore: boolean; oldestId: number | null }>(
      `/api/records/${id}/actions?before=${before}${limit != null ? `&limit=${limit}` : ''}`,
    ),
  /**
   * Экспорт записей типа в CSV (сырой текст с BOM, как отдаёт бэк).
   *
   * Возвращаем ещё и признак обрезки: у выгрузки есть потолок, и человек
   * должен узнать, что получил не всё, — иначе решит, что записей столько.
   */
  exportRecordsCsv: async (
    type: string, limit?: number, filter?: FilterGroup, ids?: number[]
  ): Promise<{ csv: string; rows: number; truncated: boolean }> => {
    // Фильтр — дерево условий, в адрес его не уложить: шлём телом. ids — строки
    // экрана после отбора в браузере, в его порядке (жучок №160).
    const res = await fetch('/api/records/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ type, ...taskScopeParams(), ...(limit != null ? { limit } : {}), ...(filter ? { filter } : {}), ...(ids ? { ids } : {}) }),
    });
    if (!res.ok) throw new Error(t('Не удалось выгрузить: HTTP {v0}', { v0: res.status }));
    return {
      csv: await res.text(),
      rows: Number(res.headers.get('X-Export-Rows') ?? 0),
      truncated: res.headers.get('X-Export-Truncated') === 'true',
    };
  },
  // Импорт записей из CSV. dryRun=true — только проверка (без создания).
  importRecords: (type: string, csv: string, dryRun: boolean) =>
    req<ImportResult>('/api/records/import', {
      method: 'POST',
      body: JSON.stringify({ objectTypeKey: type, csv, dryRun })
    }),
  /**
   * Подсказки DaData через наш API: организации, адреса, банки.
   *
   * Ключ DaData платный, поэтому в браузер он не попадает — запрос идёт на
   * сервер, а тот подписывает его своим ключом.
   */
  dadata: (kind: 'party' | 'address' | 'bank', query: string) =>
    req<Array<Record<string, unknown>>>(`/api/dadata/${kind}?q=${encodeURIComponent(query)}`),
  /** Настроены ли подсказки: без ключа поиск в карточке не показываем. */
  enrichParty: (id: number, inn: string, kpp?: string, ogrn?: string) => req<RecordDetail>(`/api/records/${id}/dadata`, { method: 'POST', body: JSON.stringify({inn,kpp,ogrn}) }),
  dadataConfigured: () => req<{ configured: boolean }>('/api/dadata/status'),
  verifyParty: (id: number, apply: PartyVerifiedField[] = []) => req<{ record: RecordFull; verification: PartyVerification }>(`/api/records/${id}/dadata/verify`, { method: 'POST', body: JSON.stringify({ apply }) }),
  /** idempotencyKey — ключ формы: повтор запроса с ним не создаст вторую запись (GitLab #112). */
  createRecord: (body: unknown, opts?: { idempotencyKey?: string }) =>
    req<RecordRow>('/api/records', {
      method: 'POST',
      body: JSON.stringify(body),
      ...(opts?.idempotencyKey ? { headers: { 'Idempotency-Key': opts.idempotencyKey } } : {}),
    }),
  // Короткий справочник для выпадающих списков: только номер и название.
  /** Короткий справочник для выбора (до 50 записей); q — поиск по названию на сервере. */
  recordsLookup: (type: string, q?: string) =>
    req<{ id: number; title: string | null }[]>(
      `/api/records/lookup?type=${encodeURIComponent(type)}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
    ),
  updateRecord: (id: number, body: unknown) =>
    req<RecordDetail>(
      `/api/records/${id}`, { method: 'PATCH', body: JSON.stringify(body) },
    ),
  // Удаление одной записи (RBAC can-delete; 403 без прав, 404 если не видна).
  // Мягкое: ставит records.deleted_at, физически строку удаляет только воркер (>30 дней).
  deleteRecord: (id: number) => req<{ ok: true }>(`/api/records/${id}`, { method: 'DELETE' }),
  // Корзина: список мягко удалённых записей, видимых viewer'у, и восстановление одной из них.
  trashTypes: () => req<Array<{ key: string; name: string }>>('/api/records/trash/types'),
  trash: (limit = 200, before?: { at: string; id: number }, filter?: { type: string; q: string }) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filter?.q) params.set('q', filter.q);
    if (filter?.type) params.set('type', filter.type);
    if (before) {
      params.set('before', before.at);
      params.set('beforeId', String(before.id));
    }
    return req<RecordFull[]>(`/api/records/trash?${params}`);
  },
  restoreRecord: (id: number) => req<{ ok: true }>(`/api/records/${id}/restore`, { method: 'POST', body: '{}' }),
  // Дублирование записи (RBAC can-create; 403 без прав). Возвращает новую копию.
  cloneRecord: (id: number) => req<RecordRow>(`/api/records/${id}/clone`, { method: 'POST', body: '{}' }),
  // Массовые операции (смена статуса / удаление / обновление) — частичный успех по элементам.
  /** Прогресс проекта по задачам: закрыто из всех (GitLab #29). */
  projectProgress: (id: number) => req<ProjectProgress>(`/api/projects/${id}/progress`),
  recordChildren: (id: number) =>
    req<{
      id: number; title: string; objectTypeKey: string; statusName: string | null; statusActive: boolean | null;
      dueAt: string | null;
      /** Свои исполнители подзадачи: у подзадач эпика они разные. */
      assignees: { id: number; name: string }[];
    }[]>(`/api/records/${id}/children`),
  /** Что ссылается на запись (видимое): для подтверждения удаления (GitLab #103). */
  recordDependents: (id: number) => req<RecordDependents>(`/api/records/${id}/dependents`),
  /** «На удаление»: пометить запись или снять пометку. Возвращает свежую карточку. */
  requestDeletion: (id: number) =>
    req<RecordDetail>(`/api/records/${id}/delete-request`, { method: 'POST', body: '{}' }),
  cancelDeletionRequest: (id: number) =>
    req<RecordDetail>(`/api/records/${id}/delete-request`, { method: 'DELETE' }),
  /** source: источник в Корзине или (без права удаления) помечен «На удаление». */
  mergeRecord: (id: number, targetId: number) =>
    req<{ ok: true; targetId: number; movedActions: number; source: 'trashed' | 'delete_requested' }>(`/api/records/${id}/merge`, {
      method: 'POST', body: JSON.stringify({ targetId }),
    }),
  recordsBatch: (body: BatchInput) => req<BatchResult>('/api/records/batch', { method: 'POST', body: JSON.stringify(body) }),
  /** Смена статуса. comment обязателен для переходов с флагом «требуется комментарий». */
  setStatus: (
    id: number,
    statusKey: string,
    comment?: string,
    opts: { closeChildren?: boolean; resolution?: TaskResolution; returnReason?: TaskReturnReason; returnNote?: string } = {},
  ) =>
    req<RecordDetail>(
      `/api/records/${id}/status`,
      { method: 'POST', body: JSON.stringify({ statusKey, ...(comment ? { comment } : {}), ...opts }) },
    ),
  // Move-It = Change-It: сменить тип записи (перемещение с сохранением идентичности/ленты).
  moveRecord: (id: number, targetTypeKey: string, statusKey?: string) =>
    req<RecordDetail>(`/api/records/${id}/move`, { method: 'POST', body: JSON.stringify({ targetTypeKey, ...(statusKey ? { statusKey } : {}) }) }),
  buttons: (key: string) => req<ButtonRow[]>(`/api/object-types/${key}/buttons`),
  recordButtons: (id: number) => req<ButtonRow[]>(`/api/records/${id}/buttons`),
  runButton: (
    id: number,
    buttonId: number,
    opts: { closeChildren?: boolean; comment?: string; returnReason?: TaskReturnReason; returnNote?: string } = {},
  ) => req<RecordDetail>(`/api/records/${id}/buttons/${buttonId}`, { method: 'POST', body: JSON.stringify(opts) }),
  /**
   * Пользователи аккаунта для списков: исполнители, @упоминания, фильтры.
   * kind отличает агента от человека, status — действующую учётку от
   * заблокированной; группировкой и отбором занимается lib/people.ts.
   */
  users: () => req<Person[]>('/api/users'),
  // --- команды (рабочие пространства) ---
  teams: () => req<TeamRow[]>('/api/teams'),
  teamMembers: (id: number) => req<TeamMember[]>(`/api/teams/${id}/members`),
  createTeam: (name: string) => req<TeamRow>('/api/teams', { method: 'POST', body: JSON.stringify({ name }) }),
  renameTeam: (id: number, name: string) => req<{ ok: true }>(`/api/teams/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteTeam: (id: number) => req<{ ok: true }>(`/api/teams/${id}`, { method: 'DELETE' }),
  addTeamMember: (id: number, userId: number) => req<{ ok: true }>(`/api/teams/${id}/members`, { method: 'POST', body: JSON.stringify({ userId }) }),
  removeTeamMember: (id: number, userId: number) => req<{ ok: true }>(`/api/teams/${id}/members/${userId}`, { method: 'DELETE' }),
  // --- права доступа по типу объекта (матрица роль × действие) ---
  objectPermissions: (key: string) => req<ObjectPermission[]>(`/api/object-types/${key}/permissions`),
  // --- row-level: видимость записей (row_scope) per роль ---
  // Сохраняет объектные права вместе с rowScope (отдельный роут adminRouter).
  setRowScopes: (key: string, permissions: ObjectPermission[]) =>
    req<ObjectPermission[]>(`/api/object-types/${key}/row-scopes`, { method: 'PUT', body: JSON.stringify({ permissions }) }),
  // --- field-level права (поля × роль → просмотр/редактирование) ---
  fieldPermissions: (key: string) => req<FieldPermission[]>(`/api/object-types/${key}/field-permissions`),
  setFieldPermissions: (key: string, permissions: FieldPermission[]) =>
    req<FieldPermission[]>(`/api/object-types/${key}/field-permissions`, { method: 'PUT', body: JSON.stringify({ permissions }) }),
  // --- справочники (управляемые списки значений) ---
  directories: () => req<Directory[]>('/api/directories'),
  directory: (id: number) => req<DirectoryDetail>(`/api/directories/${id}`),
  createDirectory: (name: string) => req<Directory>('/api/directories', { method: 'POST', body: JSON.stringify({ name }) }),
  renameDirectory: (id: number, name: string) => req<{ ok: true }>(`/api/directories/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteDirectory: (id: number) => req<{ ok: true }>(`/api/directories/${id}`, { method: 'DELETE' }),
  addDirValue: (dirId: number, value: string, color?: string | null) => req<DirectoryValue>(`/api/directories/${dirId}/values`, { method: 'POST', body: JSON.stringify({ value, color }) }),
  updateDirValue: (id: number, body: { value?: string; color?: string | null }) => req<DirectoryValue>(`/api/directory-values/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteDirValue: (id: number) => req<{ ok: true }>(`/api/directory-values/${id}`, { method: 'DELETE' }),
  // --- глубина Planfix: лента, исполнители, воронка, контакты, поиск ---
  // страница записи (развёрнутое описание)
  recordPage: (id: number) =>
    req<{ recordId: number; content: string; updatedAt: string | null; updatedBy: number | null }>(`/api/records/${id}/page`),
  saveRecordPage: (id: number, content: string) =>
    req<{ recordId: number; content: string; updatedAt: string | null; updatedBy: number | null }>(
      `/api/records/${id}/page`, { method: 'PUT', body: JSON.stringify({ content }) },
    ),
  addComment: (
    id: number, text: string,
    opts?: { parentActionId?: number | null; isHidden?: boolean; html?: string; attachmentIds?: number[]; imagePoint?: ImagePoint },
  ) =>
    req<RecordDetail>(`/api/records/${id}/comment`, { method: 'POST', body: JSON.stringify({ text, ...(opts ?? {}) }) }),
  // правка/удаление/закрепление комментария (по id действия ленты)
  editComment: (actionId: number, text: string, html?: string | null) =>
    req<RecordDetail>(`/api/actions/${actionId}/comment`, { method: 'PUT', body: JSON.stringify({ text, html: html ?? null }) }),
  deleteComment: (actionId: number) =>
    req<RecordDetail>(`/api/actions/${actionId}/comment`, { method: 'DELETE' }),
  pinComment: (actionId: number, pinned: boolean) =>
    req<RecordDetail>(`/api/actions/${actionId}/pin`, { method: 'POST', body: JSON.stringify({ pinned }) }),
  reactToAction: (actionId: number, emoji: string) =>
    req<{ reactions: Record<string, number[]> }>(`/api/actions/${actionId}/react`, { method: 'POST', body: JSON.stringify({ emoji }) }),
  aiDraft: (id: number, prompt?: string) => req<{ text: string }>(`/api/records/${id}/ai-draft`, { method: 'POST', body: JSON.stringify({ prompt }) }),
  addAssignee: (id: number, userId: number, role = 'assignee') => req<{ id: number; name: string; role: string }[]>(`/api/records/${id}/assignees`, { method: 'POST', body: JSON.stringify({ userId, role }) }),
  removeAssignee: (id: number, userId: number, role?: string) => req<{ id: number; name: string; role: string }[]>(`/api/records/${id}/assignees/${userId}${role ? `?role=${role}` : ''}`, { method: 'DELETE' }),
  searchFunnel: (body: RecordSearchInput & { objectTypeKey: string }) =>
    req<Funnel>('/api/records/funnel', { method: 'POST', body: JSON.stringify(scopedTaskRequest(body)) }),
  funnel: (type: string, teamId?: number | null, overviewScope?: OverviewScope) => {
    const qs = new URLSearchParams({ type, ...Object.fromEntries(new URLSearchParams(taskScopeQuery())) });
    if (teamId != null) qs.set('team', String(teamId));
    if (overviewScope) qs.set('overviewScope', overviewScope);
    return req<Funnel>(`/api/records/funnel?${qs}`);
  },
  contactHistory: (id: number) => req<ContactHistory>(`/api/contacts/${id}/history`),
  /** Письмо из ленты контрагента: своё или из рабочего ящика коллеги. Чтение ничего не помечает. */
  contactMail: (id: number, messageId: number) => req<ContactMailMessage>(`/api/contacts/${id}/mail/${messageId}`),
  /** Сводка по клиенту перед звонком или встречей (GitLab #294). Ничего не сохраняет. */
  clientSummary: (contactId: number) =>
    req<ClientSummary>(`/api/crm/contacts/${contactId}/summary`, { method: 'POST' }, { timeoutMs: 60_000, timeoutMessage: t('Сводка готовится дольше обычного. Повторите позже.') }),
  /** Привязка общения к договору или сделке (GitLab #292). */
  linkCandidates: (contactId: number) => req<LinkCandidate[]>(`/api/crm/contacts/${contactId}/link-candidates`),
  linkDetails: (contactId: number, kind: LinkSourceKind, sourceId: number) =>
    req<{ link: CommunicationLink | null; history: LinkHistoryEntry[] }>(`/api/crm/contacts/${contactId}/communication-link?kind=${kind}&sourceId=${sourceId}`),
  setLink: (contactId: number, kind: LinkSourceKind, sourceId: number, recordId: number | null) =>
    req<CommunicationLink>(`/api/crm/contacts/${contactId}/communication-link`, { method: 'PUT', body: JSON.stringify({ kind, sourceId, recordId }) }),
  recordCommunications: (recordId: number) => req<{ items: ContactHistoryAction[] }>(`/api/crm/records/${recordId}/communications`),
  contactMailFile: (id: number, messageId: number, fileId: number) =>
    req<Blob>(`/api/contacts/${id}/mail/${messageId}/attachments/${fileId}/download`, undefined,
      { timeoutMs: 30_000, timeoutMessage: t('Не удалось скачать вложение вовремя. Повторите загрузку.') }, 'blob'),
  // История изменений записи (аудит полей/статусов/перемещений), новые сверху.
  recordChanges: (id: number) => req<RecordHistoryEntry[]>(`/api/records/${id}/changes`),
  // Граф структуры контрагента: узлы (сам + родитель/дети/сделки/связанные) + рёбра.
  contactGraph: (id: number) => req<ContactGraph>(`/api/contacts/${id}/graph`),
  contactDealsSum: (id: number) => req<{ count: number; sum: number | null }>(`/api/contacts/${id}/deals-sum`),
  // Поиск по записям: связи, упоминания и привязки адресов работают с ними.
  // Первая страница — выбиралки связей больше 30 совпадений не показывают.
  search: async (q: string): Promise<SearchHit[]> =>
    (await req<SearchResult>(`/api/search?q=${encodeURIComponent(q)}&${taskScopeQuery()}`)).records.data,
  // «Поиск везде» палитры: записи (страницами) и статьи вики за один запрос.
  searchEverywhere: (q: string, opts?: { page?: number; limit?: number }) => {
    const qs = new URLSearchParams({ q, ...Object.fromEntries(new URLSearchParams(taskScopeQuery())) });
    if (opts?.page != null) qs.set('page', String(opts.page));
    if (opts?.limit != null) qs.set('limit', String(opts.limit));
    return req<SearchResult>(`/api/search?${qs.toString()}`);
  },
  // --- связи записей (зависимости задач) ---
  // Все связи между записями типа `type` (для оверлея стрелок на Ганте).
  ganttLinks: (type: string) => req<GanttLink[]>(`/api/gantt/links?type=${encodeURIComponent(type)}`),
  // Связи конкретной записи (с раскрытой стороной-партнёром).
  recordLinks: (id: number) => req<RecordLink[]>(`/api/records/${id}/links`),
  // Создать связь id → toId вида kind; возвращает обновлённый список связей записи id.
  addLink: (id: number, toId: number, kind: RecordLinkKind) =>
    req<RecordLink[]>(`/api/records/${id}/links`, { method: 'POST', body: JSON.stringify({ toId, kind }) }),
  // Удалить связь по её id; возвращает обновлённый список связей записи-источника.
  deleteLink: (linkId: number) => req<RecordLink[]>(`/api/links/${linkId}`, { method: 'DELETE' }),
  // --- учёт времени по записи ---
  recordTime: (recordId: number) => req<TimeSummary>(`/api/records/${recordId}/time`),
  /** Записать время. spentOn — за какой день, userId — чьё время (по умолчанию своё). */
  addTimeFor: (recordId: number, body: { minutes: number; note?: string; spentOn?: string; userId?: number }) =>
    req<unknown>(`/api/records/${recordId}/time`, { method: 'POST', body: JSON.stringify(body) }),
  deleteTime: (id: number) => req<{ ok: true }>(`/api/time/${id}`, { method: 'DELETE' }),
  // --- справочник тегов: цвет, подсказка при вводе, переименование разом везде ---
  tags: () => req<Tag[]>('/api/tags'),
  createTag: (body: { name: string; color?: string | null }) =>
    req<Tag>('/api/tags', { method: 'POST', body: JSON.stringify(body) }),
  updateTag: (id: number, patch: { name?: string; color?: string | null }) =>
    req<Tag>(`/api/tags/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteTag: (id: number, withRecords = false) =>
    req<{ removedFrom: number }>(`/api/tags/${id}${withRecords ? '?withRecords=1' : ''}`, { method: 'DELETE' }),
  // Правка записи времени: минуты, примечание, день. Права — как на удаление:
  // свою правит автор, чужую — владелец или администратор.
  updateTime: (id: number, patch: { minutes?: number; note?: string; spentOn?: string | null }) =>
    req<TimeEntry>(`/api/time/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  // --- расход токенов агентами по записи ---
  recordTokens: (recordId: number) => req<AgentUsageSummary>(`/api/records/${recordId}/tokens`),
  // --- ссылки на код в записи ---
  recordGit: (recordId: number) => req<RecordGit>(`/api/records/${recordId}/git`),
  // --- репозитории Git и журнал вебхука (владелец, администратор) ---
  gitRepos: () => req<GitRepoSetting[]>('/api/git/repos'),
  updateGitRepo: (id: number, patch: Partial<{
    baseUrl: string; projectPath: string; defaultBranch: string | null; title: string; isPrimary: boolean;
    signingSecret: string | null; token: string | null;
  }>) => req<GitRepoSetting>(`/api/git/repos/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  gitEvents: (limit = 50, failed = false) => req<GitEventRow[]>(`/api/git/events?limit=${limit}${failed ? '&failed=1' : ''}`),
  retryFailedGitEvents: () => req<{ applied: number; failed: number; left: number }>('/api/git/events/retry-failed', { method: 'POST' }),
  retryGitEvent: (id: number) => req<{ result: string }>(`/api/git/events/${id}/retry`, { method: 'POST' }),
  attachCommit: (recordId: number, body: { url?: string; sha?: string; title?: string }) =>
    req<CommitRef[]>(`/api/records/${recordId}/commits`, { method: 'POST', body: JSON.stringify(body) }),
  detachCommit: (recordId: number, sha: string) =>
    req<CommitRef[]>(`/api/records/${recordId}/commits/${encodeURIComponent(sha)}`, { method: 'DELETE' }),
  // --- уведомления (колокольчик) ---
  notifications: (limit = 30, browser = false) => req<{ items: Notification[]; unread: number; browserItems?: Notification[] }>(
    `/api/notifications?limit=${limit}${browser ? '&browser=1' : ''}`,
  ),
  requestNotificationEmailCode: () => req<{ ok: boolean }>('/api/notifications/email/code', { method: 'POST' }),
  verifyNotificationEmail: (code: string) => req<{ ok: boolean }>('/api/notifications/email/verify', {
    method: 'POST', body: JSON.stringify({ code }),
  }),
  markNotificationsRead: (ids?: number[]) => req<{ ok: true } | unknown>('/api/notifications/read', { method: 'POST', body: JSON.stringify({ ids }) }),
  // Сводка непрочитанных, сгруппированная по типу (для вкладки «Сводка»).
  notificationDigest: () => req<NotificationDigest>('/api/notifications/digest'),
  // Текущие настройки уведомлений (мьют типов + дайджест).
  notificationPrefs: () => req<NotificationPrefs>('/api/notifications/prefs'),
  // Сохранить настройки уведомлений (частичный патч); возвращает обновлённые prefs.
  saveNotificationPrefs: (patch: NotificationPrefsPatch) =>
    req<NotificationPrefs>('/api/notifications/prefs', { method: 'PUT', body: JSON.stringify(patch) }),
  // Привязка Telegram (Настройки → Уведомления → Telegram): статус, код привязки, отвязка.
  telegramStatus: () => req<{ linked: boolean }>('/api/notifications/telegram'),
  createTelegramLinkCode: () =>
    req<{ code: string; expiresAt: string }>('/api/notifications/telegram/link-code', { method: 'POST', body: '{}' }),
  unlinkTelegram: () => req<{ ok: true }>('/api/notifications/telegram', { method: 'DELETE' }),
  chronicle: (params: ChronicleQuery = {}) => {
    const qs = new URLSearchParams({ limit: String(params.limit ?? 200) });
    if (params.periodDays != null) qs.set('periodDays', String(params.periodDays));
    if (params.eventGroups?.length) qs.set('eventGroups', params.eventGroups.join(','));
    if (params.objectTypes?.length) qs.set('objectTypes', params.objectTypes.join(','));
    if (params.authorId != null) qs.set('authorId', String(params.authorId));
    if (params.q?.trim()) qs.set('q', params.q.trim());
    return req<ChronicleResult>(`/api/chronicle?${qs.toString()}`);
  },
  // --- сохранённые фильтры («планировщики») ---
  views: (type: string) => req<SavedView[]>(`/api/views?type=${encodeURIComponent(type)}`),
  /** replaces — правка: заменить этот фильтр новым одной операцией (сервер, views.ts). */
  createView: (body: { name: string; objectTypeKey: string; conditions: Record<string, unknown>; view?: string | null; replaces?: number }) =>
    req<SavedView>('/api/views', { method: 'POST', body: JSON.stringify(body) }),
  deleteView: (id: number) => req<{ ok: true }>(`/api/views/${id}`, { method: 'DELETE' }),
  ...aiApi,
  ...reportsApi,
  // --- аналитический «Обзор» ---
  overview: (period: OverviewPeriod, scope: OverviewScope, teamId?: number | null) =>
    req<OverviewData>(`/api/overview?period=${period}&scope=${scope}&${taskScopeQuery()}${teamId != null ? `&team=${teamId}` : ''}`),
  overviewRecords: (filter: OverviewFilter, page: number, limit: number) => {
    const { kind, stage, scope, period, teamId } = filter;
    const qs = new URLSearchParams({ kind, scope, period, page: String(page), limit: String(limit) });
    if (teamId != null) qs.set('team', String(teamId));
    if (stage != null) qs.set('stage', stage);
    if (filter.ownerId != null) qs.set('ownerId', String(filter.ownerId));
    if (filter.ownerName != null) qs.set('ownerName', filter.ownerName);
    if (kind === 'deadlines') new URLSearchParams(taskScopeQuery()).forEach((value, key) => qs.set(key, value));
    return req<OverviewPage>(`/api/overview/records?${qs}`);
  },
  // --- календарь: события (задачи+встречи+внешние) и подключённые календари ---
  calendar: calendarApi,
  // --- почтовый клиент: папки, письма, отправка, действия ---
  mail: {
    ...mailApi,
    convert: (id: number, body: MailConvertInput) =>
      req<MailConvertResult>(`/api/mail/messages/${id}/convert`, { method: 'POST', body: JSON.stringify(body) }),
  },
  // загрузка вложения к записи (сырое тело, как у картинок страницы)
  uploadRecordAttachment: async (recordId: number, file: File, opts?: { draft?: boolean; signal?: AbortSignal }): Promise<RecordAttachment> => {
    const r = await fetch(`/api/records/${recordId}/attachments?name=${encodeURIComponent(file.name)}${opts?.draft ? '&draft=1' : ''}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
        'Content-Type': 'application/octet-stream',
        'X-File-Type': file.type || 'application/octet-stream',
      },
      body: file, signal: opts?.signal,
    });
    if (!r.ok) {
      const msg = await r.json().catch(() => null) as { error?: string } | null;
      throw new Error(msg?.error ?? t('Не удалось загрузить файл'));
    }
    return await r.json() as RecordAttachment;
  },
  // вложения записи (перенесённые из писем)
  recordAttachments: (recordId: number, latest = false) =>
    req<RecordAttachment[]>(`/api/records/${recordId}/attachments${latest ? '?latest=1' : ''}`),
  imageComments: (recordId: number, id: number, version: number, signal?: AbortSignal) =>
    req<ImageComments>(`/api/records/${recordId}/attachments/${id}/versions/${version}/points`, { signal }),
  attachmentVersions: (recordId: number, id: number, signal?: AbortSignal) =>
    req<RecordAttachment[]>(`/api/records/${recordId}/attachments/${id}/versions`, { signal }),
  uploadAttachmentVersion: (recordId: number, id: number, baseVersion: number, file: File, signal?: AbortSignal) =>
    req<{ id: number; version: number; filename: string }>(
      `/api/records/${recordId}/attachments/${id}/versions?baseVersion=${baseVersion}&name=${encodeURIComponent(file.name)}`, {
        method: 'POST', signal, body: file,
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': file.type || 'application/octet-stream' },
      }),
  previewOffice: (id: number, version: number, signal?: AbortSignal) =>
    req<OfficePreview>(`/api/attachments/${id}/preview?version=${version}`, { signal }),
  // своё вложение: переименовать и удалить (жучок №175)
  renameRecordAttachment: (recordId: number, attachmentId: number, filename: string, baseVersion = 1) =>
    req<{ id: number; filename: string }>(`/api/records/${recordId}/attachments/${attachmentId}`, {
      method: 'PATCH', body: JSON.stringify({ filename, baseVersion }),
    }),
  deleteRecordAttachment: (recordId: number, attachmentId: number, baseVersion = 1) =>
    req<{ ok: true }>(`/api/records/${recordId}/attachments/${attachmentId}?baseVersion=${baseVersion}`, { method: 'DELETE' }),
  // Картинки страницы записи. Файлы отдаются под обычной аутентификацией,
  // поэтому <img src> напрямую в них не сходит — содержимое берём запросом с
  // токеном и показываем через objectURL (как вложения и документы).
  uploadRecordImage: async (
    recordId: number, file: File
  ): Promise<{ id: number; key: string; url: string; filename: string; mime: string; size: number }> => {
    // Тело — сырые байты: разбирать многочастную форму ради одного файла незачем.
    const r = await fetch(
      `/api/records/${recordId}/files?name=${encodeURIComponent(file.name)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
          'Content-Type': 'application/octet-stream',
        },
        body: file,
      }
    );
    if (!r.ok) {
      const msg = await r.json().catch(() => null) as { error?: string } | null;
      throw new Error(msg?.error ?? t('Не удалось загрузить картинку'));
    }
    return r.json();
  },
  /** Запись разговора из закрытого хранилища; причина отказа — текстом сервера («ещё не получена», «нет доступа»). */
  callRecording: async (actionId: number): Promise<Blob> => {
    const r = await fetch(`/api/inbound/calls/${actionId}/recording`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}` },
    });
    if (!r.ok) {
      const body = await r.json().catch(() => null) as { error?: string } | null;
      throw new Error(body?.error || t('Не удалось загрузить запись разговора'));
    }
    return r.blob();
  },
  /** Вернуть в очередь запись в состоянии «не удалось получить». */
  retryCallRecording: (actionId: number) => req<{ ok: true; status: 'pending' }>(`/api/inbound/calls/${actionId}/recording/retry`, { method: 'POST' }),
  /** Может ли сотрудник звонить из карточки: есть ли у него подтверждённый добавочный в АТС. */
  callAvailability: () => req<{ available: boolean; extension: string | null; reason: string | null }>('/api/inbound/calls/availability'),
  /** АТС звонит на добавочный сотрудника и соединяет с клиентом. Номер — в теле запроса, не в адресе. */
  callBack: (recordId: number, phone: string) => req<{ ok: true; extension: string | null }>('/api/inbound/calls/callback', {
    method: 'POST', body: JSON.stringify({ recordId, phone }),
  }),
  fileBlob: async (key: string): Promise<Blob> => {
    const r = await fetch(`/api/files/${key}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}` },
    });
    if (!r.ok) throw new Error(t('Не удалось загрузить картинку'));
    return r.blob();
  },
  /**
   * Свой файл по ссылке из документа: вложение статьи вики или записи.
   *
   * Переход по ссылке напрямую даёт 401 — токен живёт в localStorage, а <a href>
   * заголовков не шлёт. Поэтому содержимое забираем запросом, а браузеру отдаём
   * готовый blob (см. page-files.ts).
   */
  internalFileBlob: async (href: string): Promise<{ blob: Blob; filename: string }> => {
    const r = await fetch(href, { headers: authHeader() });
    if (!r.ok) {
      throw new Error(r.status === 404 ? t('Файл не найден') : t('Не удалось скачать файл'));
    }
    return {
      blob: await r.blob(),
      filename: fileNameFromDisposition(r.headers.get('Content-Disposition')),
    };
  },
  /** Выгрузка задачи файлом: json — карточка с лентой, zip — она же и файлы. */
  exportRecord: async (
    id: number, format: 'json' | 'zip'
  ): Promise<{ blob: Blob; filename: string }> => {
    const r = await fetch(`/api/records/${id}/export?format=${format}`, { headers: authHeader() });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error || t('Не удалось выгрузить задачу'));
    }
    return {
      blob: await r.blob(),
      filename: fileNameFromDisposition(r.headers.get('Content-Disposition')),
    };
  },
  downloadAttachment: async (id: number, version?: number, signal?: AbortSignal): Promise<Blob> => {
    const r = await fetch(`/api/attachments/${id}/download${version ? '?version=' + version : ''}`, {
      signal,
      headers: { Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}` },
    });
    if (!r.ok) throw new Error(t('Не удалось скачать файл'));
    return r.blob();
  },
  // --- метки данных (Data Tags): конфиг меток + строки данных у записей + сводки ---
  dataTags: {
    list: () => req<DataTag[]>('/api/data-tags'),
    create: (body: DataTagInput) => req<DataTag>('/api/data-tags', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: number, patch: Partial<DataTagInput> & { isActive?: boolean }) =>
      req<DataTag>(`/api/data-tags/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
    remove: (id: number) => req<{ ok: true }>(`/api/data-tags/${id}`, { method: 'DELETE' }),
    forRecord: (recordId: number) => req<RecordDataTags>(`/api/records/${recordId}/data-tags`),
    addEntry: (recordId: number, dataTagId: number, values: Record<string, unknown>) =>
      req<DataTagEntry>(`/api/records/${recordId}/data-tags`, { method: 'POST', body: JSON.stringify({ dataTagId, values }) }),
    updateEntry: (recordId: number, entryId: number, values: Record<string, unknown>) =>
      req<DataTagEntry>(`/api/records/${recordId}/data-tags/${entryId}`, { method: 'PUT', body: JSON.stringify({ values }) }),
    deleteEntry: (recordId: number, entryId: number) =>
      req<{ ok: true }>(`/api/records/${recordId}/data-tags/${entryId}`, { method: 'DELETE' })
  },
  // --- модуль «Документы»: шаблоны (конструктор) + версии у записей ---
  // type — опционально; фильтрует шаблоны этого типа ИЛИ без типа (применимые к записи).
  documentTemplates: (type?: string) =>
    req<DocumentTemplate[]>(`/api/document-templates${type ? `?type=${encodeURIComponent(type)}` : ''}`),
  createDocTemplate: (body: DocumentTemplateInput) =>
    req<DocumentTemplate>('/api/document-templates', { method: 'POST', body: JSON.stringify(body) }),
  updateDocTemplate: (id: number, patch: DocumentTemplatePatch) =>
    req<DocumentTemplate>(`/api/document-templates/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteDocTemplate: (id: number) =>
    req<{ ok: true }>(`/api/document-templates/${id}`, { method: 'DELETE' }),
  // сгенерированные документы записи (новые сверху)
  recordDocuments: (recordId: number) =>
    req<GeneratedDocument[]>(`/api/records/${recordId}/documents`),
  generateDocument: (recordId: number, templateId: number) =>
    req<GeneratedDocument>(`/api/records/${recordId}/documents`, { method: 'POST', body: JSON.stringify({ templateId }) }),
  deleteDocument: (id: number) => req<{ ok: true }>(`/api/documents/${id}`, { method: 'DELETE' }),
  boards: boardsApi,
  devIntake: intakeApi,
  devProjectUpdates: devProjectUpdatesApi,
  devReleases: devReleasesApi,
  devForecast: devForecastApi,
  devSprints: devSprintsApi,
  devCode: devCodeApi,
  devReports: devReportsApi,
  devMyWork: devMyWorkApi,
  devOverview: devOverviewApi,
  devBacklog: devBacklogApi,
  devProductReleases: devProductReleasesApi,
  devProductVersions: devProductVersionsApi,
  devProjects: devProjectsApi,
  devRoadmap: devRoadmapApi,
  devIdeas: devIdeasApi,
  devAgentRuns: devAgentRunsApi,
  devIncidents: devIncidentsApi,
  devQa: devQaApi,
  devEpics: devEpicsApi,
  devDecisions: devDecisionsApi,
  devViews: devViewsApi,
  devDeliveries: devDeliveriesApi,
  devPublications: devPublicationsApi,
  devSecurity: devSecurityApi,
  /** Статус связанных задач разработки и версия исправления (обращение) или счётчик ожидающих обращений (задача) (#417). */
  recordDevStatus: (recordId: number) => req<RecordDevStatusResult>(`/api/records/${recordId}/dev-status`),
  devDesign: devDesignApi,
  devDocsReminder: devDocsReminderApi,
  devRepoDocs: devRepoDocsApi,
  meetingOutcomes: meetingOutcomesApi,
  kbEngagement: kbEngagementApi,
  kbHealth: kbHealthApi,
  devAgentAnalytics: devAgentAnalyticsApi,
  // --- Финансы (данные 1С, только владелец) ---
  finance: financeApi,
};

export interface ButtonRow {
  id: number; label: string; color: string;
  targetStatusKey: string | null; scenarioId: number | null;
  workflowId?: number | null;
  inMenu: boolean; silent: boolean; position: number;
  showConditions?: { logic?: string; items?: { field: string; op: string; value: unknown }[] };
}
