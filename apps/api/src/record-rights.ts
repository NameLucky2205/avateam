/*
 * Кто что вправе делать с записью — чистые правила без базы.
 *
 * Правило владельца (на весь продукт): у задачи менять вправе администратор,
 * постановщик и исполнитель; наблюдатель только читает. Проверка — на сервере.
 *
 * Жучки QA 19.10.2026 (роль «Участник»):
 * - №230: наблюдатель перетаскиванием на доске менял статус. Право давала
 *   любая строка record_assignees, в том числе наблюдателя (role='auditor');
 * - №231: исполнитель, не постановщик, удалял чужую задачу в Корзину;
 * - №229: соисполнитель снимал с задачи другого исполнителя;
 * - №227, №232: время за коллегу вносил кто угодно, а внёсший не мог его
 *   исправить — правом считался только владелец часов;
 * - №228: недоступное показывалось и молча отклонялось тостом — карточке
 *   нужны права текущего человека на запись (recordRights).
 *
 * Участник (role='participant': оператор линии обращения, участник Planfix)
 * работает с записью наравне с исполнителем — так было и до этих правок
 * (record-roles.ts: наблюдателем его не делают, чтобы он не потерял право
 * менять), поэтому право остаётся. Наблюдатель — сильнее роли в аккаунте:
 * даже администратор, отмеченный наблюдателем, только читает (server.ts).
 *
 * Проверяется тестами (__tests__/record-rights.test.ts).
 */

import { i18n, t } from '@avateam/shared';

export type Verdict = { ok: true } | { ok: false; status: number; error: string };

const OK: Verdict = { ok: true };
const deny = (status: number, error: string): Verdict => ({ ok: false, status, error });

export const OBSERVER_READ_ONLY = 'Роль «наблюдатель» на этой записи — доступно только чтение';
export const TASK_CHANGE_DENIED = 'Менять задачу могут только её постановщик, исполнитель или администратор';
export const TASK_DELETE_DENIED =
  'Удалить задачу может только её постановщик или администратор — поставьте её на удаление';
export const TASK_RESTORE_DENIED = i18n(
  'Восстановить задачу может только её постановщик или администратор',
);
export const TYPE_DELETE_DENIED = 'Недостаточно прав на удаление записи';
export const TYPE_RESTORE_DENIED = i18n('Недостаточно прав на восстановление записи');
export const REMOVE_OTHERS_DENIED =
  'Снять другого человека с задачи может только её постановщик или администратор — себя вы можете снять сами';
export const LAST_ASSIGNEE_DENIED =
  'Это последний исполнитель задачи, а исполнитель обязателен — сначала назначьте другого';
export const TIME_FOR_OTHERS_DENIED =
  'Время за коллегу вносит администратор — себе вы можете записать своё';
export const TIME_ENTRY_DENIED =
  'Исправить или удалить запись времени может тот, чьё это время, тот, кто её внёс, или администратор';

/** Роли на записи, с которыми задачу можно менять. Наблюдателя здесь нет намеренно. */
const CHANGING_ROLES: ReadonlySet<string> = new Set(['assignee', 'participant']);

/** Руководитель в смысле прав: владелец аккаунта и администратор (как в helpdesk/rights.ts). */
export function isManagerRole(accountRole: string | null | undefined): boolean {
  return accountRole === 'owner' || accountRole === 'admin';
}

/** Человек и его отношение к записи — всё, что нужно правилам. */
export interface RecordActor {
  /** Роль в аккаунте; null у внутренних вызовов без человека. */
  accountRole: string | null;
  actorId: number | null;
  /** Постановщик (records.author_id) — он сам. */
  isAuthor: boolean;
  /** Его строки в record_assignees: 'assignee' | 'participant' | 'auditor'. */
  recordRoles: readonly string[];
}

export function isObserver(roles: readonly string[]): boolean {
  return roles.includes('auditor');
}

/**
 * Вправе ли человек менять запись в обход формы: статус, доска, оценка, состав.
 * Наблюдатель — отказ на записи любого типа; остальные правила — только у задач
 * (у сделок и договоров права по типу, их проверяет can()).
 */
export function changeVerdict(actor: RecordActor, isTask: boolean): Verdict {
  if (actor.actorId != null && isObserver(actor.recordRoles)) return deny(403, OBSERVER_READ_ONLY);
  if (!isTask) return OK;
  if (actor.actorId == null) return OK; // внутренний вызов: сценарий, импорт, воркер
  if (isManagerRole(actor.accountRole)) return OK;
  if (actor.isAuthor || actor.recordRoles.some((r) => CHANGING_ROLES.has(r))) return OK;
  return deny(403, TASK_CHANGE_DENIED);
}

/**
 * Удалить запись в Корзину или восстановить из неё (#497). Право удаления типа
 * (can_delete) обязательно; наблюдатель всегда получает отказ; у задачи сверх
 * этого — только постановщик или администратор (жучок №231). Остальным для
 * удаления карточка предлагает «Поставить на удаление» (records-delete-request.ts).
 */
export function deleteVerdict(
  actor: RecordActor,
  input: { isTask: boolean; canDeleteType: boolean; action?: 'delete' | 'restore' },
): Verdict {
  const isRestore = input.action === 'restore';
  if (!input.canDeleteType) return deny(403, isRestore ? t(TYPE_RESTORE_DENIED) : TYPE_DELETE_DENIED);
  if (actor.actorId != null && isObserver(actor.recordRoles)) return deny(403, OBSERVER_READ_ONLY);
  if (!input.isTask || actor.actorId == null) return OK;
  if (isManagerRole(actor.accountRole) || actor.isAuthor) return OK;
  return deny(403, isRestore ? t(TASK_RESTORE_DENIED) : TASK_DELETE_DENIED);
}

/**
 * Снять человека с задачи (жучок №229). Себя снимает любой, кто на ней есть;
 * других — постановщик и администратор. Последнего исполнителя задачи, у
 * которой он обязателен, не снимает никто: правило «исполнитель обязателен»
 * иначе нарушалось бы одним щелчком.
 */
export function removeMemberVerdict(actor: RecordActor, input: {
  isTask: boolean;
  /** Задаче нужен исполнитель (не «Разработка»). */
  requiresAssignee: boolean;
  targetUserId: number;
  /** Снимаемые строки включают исполнителя или участника (не только наблюдателя). */
  removesWorker: boolean;
  /** Сколько исполнителей и участников (не наблюдателей) останется после снятия. */
  remainingAssignees: number;
}): Verdict {
  if (!input.isTask) return OK;
  const self = actor.actorId != null && actor.actorId === input.targetUserId;
  if (!self && actor.actorId != null && !isManagerRole(actor.accountRole) && !actor.isAuthor) {
    return deny(403, REMOVE_OTHERS_DENIED);
  }
  if (input.requiresAssignee && input.removesWorker && input.remainingAssignees < 1) {
    return deny(409, LAST_ASSIGNEE_DENIED);
  }
  return OK;
}

/** Записать время на человека (жучок №227): своё — любой, за коллегу — руководитель. */
export function logTimeVerdict(input: { accountRole: string | null; actorId: number; targetUserId: number }): Verdict {
  if (input.targetUserId === input.actorId || isManagerRole(input.accountRole)) return OK;
  return deny(403, TIME_FOR_OTHERS_DENIED);
}

/** Исправить или удалить запись времени (жучок №232): чьё время, кто внёс, администратор. */
export function timeEntryVerdict(input: {
  accountRole: string | null; actorId: number; entryUserId: number; entryCreatedBy: number | null;
}): Verdict {
  if (isManagerRole(input.accountRole)) return OK;
  if (input.entryUserId === input.actorId || input.entryCreatedBy === input.actorId) return OK;
  return deny(403, TIME_ENTRY_DENIED);
}

/**
 * Права текущего человека на запись — для карточки (жучок №228): чего нельзя,
 * того интерфейс не показывает или блокирует с подсказкой readOnlyReason.
 * Правила те же, что у проверок выше, — сервер всё равно проверит каждое
 * действие сам; этот объект только не даёт кнопкам обещать лишнее.
 */
export interface RecordRights {
  /** Править поля, название, описание, срок. */
  edit: boolean;
  /** Менять статус: кнопки, выбор статуса, перенос на доске. */
  changeStatus: boolean;
  /** Удалить в Корзину; иначе — «Поставить на удаление», если requestDelete. */
  delete: boolean;
  requestDelete: boolean;
  comment: boolean;
  /** Добавлять людей: исполнителей, участников, наблюдателей. */
  addMembers: boolean;
  /**
   * Заводить подзадачу (GitLab #129): подзадача пишет «добавил подзадачу» в
   * ленту родителя и меняет его состав — это правка родителя, а не только
   * создание новой записи. Право — то же, что менять запись (changeVerdict),
   * без права правки типа родителя: тип подзадачи проверяет can(…,'create').
   */
  addChild: boolean;
  /** Снимать других (себя — всегда, если человек на записи и не наблюдатель). */
  removeOthers: boolean;
  /** Списывать время (своё). */
  logTime: boolean;
  /** Вносить время за коллегу. */
  logTimeForOthers: boolean;
  /** Почему запись только для чтения — подсказка вместо кнопок; null — правок хватает. */
  readOnlyReason: string | null;
}

export function recordRights(actor: RecordActor, input: {
  isTask: boolean; canEditType: boolean; canDeleteType: boolean;
}): RecordRights {
  const manager = isManagerRole(actor.accountRole);
  const change = changeVerdict(actor, input.isTask);
  const mayChange = input.canEditType && change.ok;
  const readOnlyReason = !input.canEditType
    ? 'Редактирование записей этого типа вам недоступно'
    : change.ok ? null : change.error;
  const observer = actor.actorId != null && isObserver(actor.recordRoles);
  return {
    edit: mayChange,
    changeStatus: mayChange,
    delete: deleteVerdict(actor, { isTask: input.isTask, canDeleteType: input.canDeleteType }).ok,
    requestDelete: mayChange,
    // Комментировать может и не исполнитель (обсуждение), но не наблюдатель.
    comment: !observer,
    addMembers: mayChange,
    addChild: change.ok,
    removeOthers: mayChange && (!input.isTask || manager || actor.isAuthor),
    logTime: !observer,
    logTimeForOthers: !observer && manager,
    readOnlyReason,
  };
}
