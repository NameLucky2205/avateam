// Движок фильтров/планировщиков (Planfix-стиль).
// Одна левая панель = селектор модуля + список преднастроенных (системных) и
// сохранённых пользователем фильтров. Здесь описаны тип условий, набор системных
// фильтров по базовому типу объекта и чистая функция сопоставления записи с условиями.

import { i18n, t } from '@/i18n';

export interface FilterConditions {
  mine?: boolean; // текущий юзер среди исполнителей
  authorMine?: boolean; // текущий юзер — автор (если поле есть; иначе игнор)
  statusState?: 'open' | 'done' | 'all'; // активный статус / завершённый / любой
  statusKey?: string;
  assigneeId?: number;
  unassigned?: boolean;
  clientWaiting?: boolean; // обращение: последнее слово за клиентом
  slaOverdue?: boolean; // обращение: срок ответа (SLA статуса) уже прошёл (AVA-61420)
  notLegacy?: boolean; // без перенесённых из Planfix (data._planfixId) — у них нет очереди
  deleteRequested?: boolean; // помечены «На удаление» — их удаляет тот, у кого есть право
  notDeleteRequested?: boolean; // без помеченных «На удаление» — влитый дубль обращения в очереди не ждёт
  supportLine?: 'l1' | 'l2'; // обращение: линия техподдержки (1-я / 2-я)
  due?: 'overdue' | 'today' | 'week' | 'none' | 'any' | 'yesterday';
  search?: string;
  projectId?: number;      // один проект (осталось для ранее сохранённых фильтров)
  projectIds?: number[];   // несколько проектов сразу
}

export interface SystemFilter {
  id: string;
  name: string;
  icon?: string;
  conditions: FilterConditions;
}

/*
 * «На удаление» — записи, которые попросили удалить те, кто удалять не вправе
 * (решение владельца 18.10.2026, жучки №163, №172). Отсюда их удаляет тот,
 * у кого право есть. Фильтр есть у каждого типа: пометить можно любую запись.
 */
const DELETE_REQUESTED: SystemFilter = { id: 'delete-requested', name: i18n('На удаление'), icon: 'Trash2', conditions: { deleteRequested: true } };

// Общие фильтры доступны для любого базового типа. «Все» всегда первым (по умолчанию).
const COMMON_FILTERS: SystemFilter[] = [
  { id: 'all', name: i18n('Все'), icon: 'Inbox', conditions: {} },
  { id: 'mine', name: i18n('Мои'), icon: 'User', conditions: { mine: true, notDeleteRequested: true } },
  { id: 'open', name: i18n('Открытые'), icon: 'CircleDot', conditions: { statusState: 'open', notDeleteRequested: true } },
  { id: 'done', name: i18n('Завершённые'), icon: 'CheckCircle2', conditions: { statusState: 'done' } },
  { id: 'unassigned', name: i18n('Без исполнителя'), icon: 'UserX', conditions: { unassigned: true, notDeleteRequested: true } },
];

// «Вчера» (срок = вчера) и «Мои долги» (мои просроченные открытые) — общие для
// задач и сделок (Planfix-стиль «долгов»).
const DEBT_FILTERS: SystemFilter[] = [
  { id: 'yesterday', name: i18n('Вчера'), icon: 'CalendarClock', conditions: { statusState: 'open', due: 'yesterday', notDeleteRequested: true } },
  { id: 'my-debts', name: i18n('Мои долги'), icon: 'AlarmClock', conditions: { mine: true, statusState: 'open', due: 'overdue', notDeleteRequested: true } },
];

const TASK_FILTERS: SystemFilter[] = [
  { id: 'today', name: i18n('Сегодня'), icon: 'CalendarClock', conditions: { statusState: 'open', due: 'today', notDeleteRequested: true } },
  ...DEBT_FILTERS,
  { id: 'overdue', name: i18n('Просроченные'), icon: 'AlarmClock', conditions: { statusState: 'open', due: 'overdue', notDeleteRequested: true } },
  { id: 'week', name: i18n('На неделю'), icon: 'CalendarRange', conditions: { statusState: 'open', due: 'week', notDeleteRequested: true } },
];

const DEAL_FILTERS: SystemFilter[] = [
  { id: 'in-progress', name: i18n('В работе'), icon: 'Loader', conditions: { statusState: 'open', notDeleteRequested: true } },
  ...DEBT_FILTERS,
  { id: 'won', name: i18n('Выиграны'), icon: 'Trophy', conditions: { statusKey: 'won', notDeleteRequested: true } },
  { id: 'lost', name: i18n('Проиграны'), icon: 'XCircle', conditions: { statusKey: 'lost', notDeleteRequested: true } },
];

/*
 * Обращения — очередь, а не сроки.
 *
 * Обращение показывало пресеты задач: «Сегодня», «Просроченные», «Мои долги».
 * Они считают по сроку, а срока у обращения нет — его ведёт SLA статуса, — и
 * все эти списки были пусты. Оператору нужны другие: что ждёт в общей очереди
 * (никто не взял) и что сейчас на нём (решение владельца 12.10.2026).
 */
const TICKET_FILTERS: SystemFilter[] = [
  { id: 'all', name: i18n('Все'), icon: 'Inbox', conditions: {} },
  // Очередь — без перенесённых из Planfix: 1 432 открытых обращения без
  // исполнителя-учётки лежали «в очереди» с ожиданием ~867 дней (аудит
  // 16.10.2026). То же условие считает «Сейчас в очереди» (helpdesk/stats.ts).
  // И без помеченных «На удаление»: влитый дубль обращения в очереди не ждёт (GitLab #90).
  { id: 'queue', name: i18n('Очередь'), icon: 'Hand', conditions: { statusState: 'open', unassigned: true, notLegacy: true, notDeleteRequested: true } },
  { id: 'line-1', name: i18n('1-я линия'), icon: 'Headphones', conditions: { statusState: 'open', supportLine: 'l1', notLegacy: true, notDeleteRequested: true } },
  { id: 'line-2', name: i18n('2-я линия'), icon: 'Layers', conditions: { statusState: 'open', supportLine: 'l2', notLegacy: true, notDeleteRequested: true } },
  { id: 'mine-open', name: i18n('Мои в работе'), icon: 'User', conditions: { mine: true, statusState: 'open', notDeleteRequested: true } },
  // «Нашего»: последнее слово за клиентом, ответить должны мы. Было «Ждут ответа» —
  // рядом со статусом «Ждёт клиента» (ждём мы) читалось наоборот, и «4 при
  // десятках в «Ждёт клиента»» принимали за сломанный счётчик (жучок №140).
  { id: 'waiting', name: i18n('Ждут нашего ответа'), icon: 'MessageCircle', conditions: { statusState: 'open', clientWaiting: true, notDeleteRequested: true } },
  // Срок ответа прошёл (AVA-61420): раньше просроченные видно было только
  // глазами по красному «просрочен …» в колонке. Без перенесённых из Planfix и
  // помеченных на удаление — как у «Очереди»: в эту линию они не поступали.
  { id: 'sla-overdue', name: i18n('Просроченные'), icon: 'AlarmClock', conditions: { statusState: 'open', slaOverdue: true, notLegacy: true, notDeleteRequested: true } },
  { id: 'open', name: i18n('Открытые'), icon: 'CircleDot', conditions: { statusState: 'open', notDeleteRequested: true } },
  { id: 'done', name: i18n('Завершённые'), icon: 'CheckCircle2', conditions: { statusState: 'done' } },
];

/**
 * Преднастроенные системные фильтры для типа объекта. «Все» всегда первый.
 * Набор определяется по КЛЮЧУ типа (deal/task/…), т.к. в метамодели `base` —
 * это поведенческий шаблон (у сделки/договора base='task'), а не равен ключу.
 */
/*
 * Справочник — не работа: у контакта нет ни исполнителя, ни «завершённости».
 *
 * Раздел «Контакт» показывал те же пресеты, что и задачи: «Открытые»,
 * «Завершённые», «Без исполнителя». Первые два давали один и тот же список
 * (у контактов один статус), третий — вообще все записи. Три пункта, которые
 * ничего не отбирают, выглядят как сломанные фильтры.
 */
const REFERENCE_FILTERS: SystemFilter[] = [
  { id: 'all', name: i18n('Все'), icon: 'Inbox', conditions: {} },
  { id: 'mine', name: i18n('Мои'), icon: 'User', conditions: { mine: true, notDeleteRequested: true } },
];

export interface DefaultFilterRoleContext {
  roleKey?: string | null;
  roleName?: string | null;
  isDev?: boolean;
  isSupportL1?: boolean;
  isSupportL2?: boolean;
}

/**
 * Пресет, с которого открывается раздел.
 *
 * У обращения переключателя «Активные / Все / Архив» больше нет (AVA-61414):
 * «Все» значит все, включая завершённые. Чтобы раздел по-прежнему открывался
 * на работе, а не на архиве, первым выбран пресет «Открытые» (а для ролей
 * 1-й/2-й линии и разработки — их профильный рабочий срез).
 */
export function defaultFilterIdFor(key: string, ctx?: DefaultFilterRoleContext): string {
  if (key !== 'ticket') return 'all';
  const roleKey = ctx?.roleKey?.trim().toLowerCase() ?? '';
  const roleName = ctx?.roleName?.trim().toLowerCase() ?? '';
  if (
    ctx?.isSupportL2
    || roleKey === 'support-l2'
    || roleKey === 'support_l2'
    || /(?:^|[\s(/-])(?:2-?я\s+лин|2\s+лин|вторая\s+лин|tier[\s-]*2(?=$|[\s)/-])|line[\s-]*2(?=$|[\s)/-])|2nd\s+line(?=$|[\s)/-])|l2(?=$|[\s)/-]))/i.test(roleName)
  ) {
    return 'line-2';
  }
  if (
    ctx?.isSupportL1
    || roleKey === 'support-l1'
    || roleKey === 'support_l1'
    || /(?:^|[\s(/-])(?:1-?я\s+лин|1\s+лин|первая\s+лин|tier[\s-]*1(?=$|[\s)/-])|line[\s-]*1(?=$|[\s)/-])|1st\s+line(?=$|[\s)/-])|l1(?=$|[\s)/-]))/i.test(roleName)
  ) {
    return 'line-1';
  }
  if (
    ctx?.isDev
    || roleKey === 'dev-role'
    || roleKey === 'dev'
    || /(?:^|[\s(/-])(?:разработчик|developer(?=$|[\s)/-]|s(?=$|[\s)/-])))/i.test(roleName)
  ) {
    return 'mine-open';
  }
  return 'open';
}

export function systemFiltersFor(key: string, base?: string): SystemFilter[] {
  const list = key === 'deal'
    ? [...COMMON_FILTERS, ...DEAL_FILTERS, DELETE_REQUESTED]
    : key === 'ticket'
      ? [...TICKET_FILTERS, DELETE_REQUESTED]
      : key === 'task' || base === 'task'
        ? [...COMMON_FILTERS, ...TASK_FILTERS, DELETE_REQUESTED]
        : base === 'contact'
          ? [...REFERENCE_FILTERS, DELETE_REQUESTED]
          : [...COMMON_FILTERS, DELETE_REQUESTED];
  return list.map((f) => ({ ...f, name: t(f.name) }));
}

// ── контекст и сопоставление ──

export interface FilterStatus {
  key: string;
  active: boolean;
}

export interface FilterContext {
  userId: number;
  statuses: FilterStatus[];
  now: Date;
}

// Минимальная форма записи, достаточная для сопоставления (RecordRow совместим по структуре).
export interface FilterableRecord {
  projectId?: number | null;
  clientWaitingSince?: string | null;
  /** Срок ответа обращения (records.sla_deadline_at). */
  slaDeadlineAt?: string | null;
  deleteRequestedAt?: string | null;
  statusKey: string | null;
  statusName?: string | null;
  /** role — исполнитель/участник/наблюдатель; без роли (старые формы) — исполнитель. */
  assignees: { id: number; role?: string }[];
  dueAt: string | null;
  data: Record<string, unknown>;
  title: string;
}

/**
 * Исполнители записи — без участников и наблюдателей, как фильтр на сервере.
 * Операторов линии добавляют к обращению участниками, чтобы они его видели;
 * «исполнителем» от этого обращение не становится.
 */
function executors(record: FilterableRecord): { id: number }[] {
  return record.assignees.filter((a) => a.role == null || a.role === 'assignee');
}

/**
 * Сколько исполнителей ВИДНО у записи.
 *
 * У перенесённых записей исполнители сохранены именами в данных, связи с
 * учётками нет. Список показывал имена, а «Без исполнителя» смотрело только на
 * связи — и выдавало записи, у которых в колонке стоят фамилии. Считаем так же,
 * как показываем (то же правило, что в records/list-model.assigneeNames).
 */
function shownAssigneeCount(record: FilterableRecord): number {
  const linked = executors(record).length;
  if (linked) return linked;
  const raw = record.data?.['_planfixAssignees'];
  if (!Array.isArray(raw)) return 0;
  return raw.filter((v) => typeof v === 'string' && v.trim().length > 0).length;
}

const DAY_MS = 86_400_000;

function startOfDayMs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

// Классификация срока относительно «сегодня» из контекста.
function dueBucket(dueAt: string | null, now: Date): 'none' | 'overdue' | 'today' | 'week' | 'future' {
  if (!dueAt) return 'none';
  const t = new Date(dueAt).getTime();
  if (Number.isNaN(t)) return 'none';
  const today = startOfDayMs(now);
  const tomorrow = today + DAY_MS;
  const weekEnd = today + 7 * DAY_MS;
  if (t < today) return 'overdue';
  if (t < tomorrow) return 'today';
  if (t < weekEnd) return 'week';
  return 'future';
}

// Завершена ли запись (статус найден в контексте и неактивен).
function isDone(record: FilterableRecord, ctx: FilterContext): boolean {
  if (record.statusKey == null) return false;
  const st = ctx.statuses.find((s) => s.key === record.statusKey);
  return st ? !st.active : false;
}

function matchesStatusState(record: FilterableRecord, state: 'open' | 'done', ctx: FilterContext): boolean {
  if (record.statusKey == null) return false;
  const st = ctx.statuses.find((s) => s.key === record.statusKey);
  if (!st) return false;
  return state === 'open' ? st.active : !st.active;
}

function matchesDue(record: FilterableRecord, due: NonNullable<FilterConditions['due']>, ctx: FilterContext): boolean {
  if (due === 'any') return true;
  const bucket = dueBucket(record.dueAt, ctx.now);
  if (due === 'none') return bucket === 'none';
  if (due === 'today') return bucket === 'today';
  if (due === 'overdue') return bucket === 'overdue' && !isDone(record, ctx);
  if (due === 'week') return bucket === 'today' || bucket === 'week';
  if (due === 'yesterday') {
    if (!record.dueAt) return false;
    const t = new Date(record.dueAt).getTime();
    if (Number.isNaN(t)) return false;
    const n = ctx.now;
    const today = startOfDayMs(n);
    // Полночь вчерашнего дня через конструктор Date — корректно в дни перехода DST
    // (в отличие от today - DAY_MS, который на таких сутках уезжает на час).
    const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1).getTime();
    return t >= yesterday && t < today && !isDone(record, ctx);
  }
  return true;
}

/**
 * Чистая функция: проходит ли запись по условиям панель-фильтра.
 * Пустые/undefined условия не фильтруют (логика AND по заданным условиям).
 */
export function matchesFilter(
  record: FilterableRecord,
  cond: FilterConditions | undefined | null,
  ctx: FilterContext,
): boolean {
  if (!cond) return true;

  // Фильтр по проекту: без него нельзя было посмотреть задачи одного проекта,
  // хотя проект у записи заполнен.
  // Проекты: поддерживаем и одиночный выбор из старых фильтров, и набор.
  const wanted = cond.projectIds?.length
    ? cond.projectIds
    : (cond.projectId != null ? [cond.projectId] : null);
  if (wanted && !wanted.includes(record.projectId ?? -1)) return false;

  if (cond.mine && !executors(record).some((a) => a.id === ctx.userId)) return false;

  if (cond.authorMine) {
    // Автор учитывается только если поле присутствует в data; иначе условие игнорируется.
    const author = record.data?.authorId ?? record.data?.author_id;
    if (author != null && Number(author) !== ctx.userId) return false;
  }

  // «Без исполнителя» считаем по видимому в списке: у перенесённых записей
  // исполнители сохранены именами в данных, и связи с учётками у них нет.
  if (cond.unassigned && shownAssigneeCount(record) !== 0) return false;
  if (cond.clientWaiting && !record.clientWaitingSince) return false;
  if (cond.slaOverdue) {
    const deadline = record.slaDeadlineAt ? new Date(record.slaDeadlineAt).getTime() : Number.NaN;
    if (Number.isNaN(deadline) || deadline >= ctx.now.getTime()) return false;
  }
  if (cond.notLegacy && record.data?._planfixId != null) return false;
  if (cond.deleteRequested && !record.deleteRequestedAt) return false;
  if (cond.notDeleteRequested && record.deleteRequestedAt) return false;
  if (cond.supportLine != null) {
    const rawLine = record.data?.support_line;
    const line = typeof rawLine === 'string' && rawLine.trim() ? rawLine.trim().toLowerCase() : 'l1';
    if (line !== cond.supportLine) return false;
  }

  if (cond.assigneeId != null && !executors(record).some((a) => a.id === cond.assigneeId)) return false;

  if (cond.statusKey != null && record.statusKey !== cond.statusKey) return false;

  if (cond.statusState === 'open' && !matchesStatusState(record, 'open', ctx)) return false;
  if (cond.statusState === 'done' && !matchesStatusState(record, 'done', ctx)) return false;

  if (cond.due != null && !matchesDue(record, cond.due, ctx)) return false;

  if (cond.search != null && cond.search.trim() !== '') {
    const q = cond.search.trim().toLowerCase();
    if (!(record.title ?? '').toLowerCase().includes(q)) return false;
  }

  return true;
}
