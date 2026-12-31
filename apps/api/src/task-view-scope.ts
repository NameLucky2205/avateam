import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { assigneeAtSql, authorAtSql } from './overview-asof.js';
import type { Viewer } from './records.js';

/** Личный срез задач отделён от прав доступа к самим записям. */
export interface TaskViewOptions {
  taskScope?: 'mine' | 'all' | 'user' | 'created' | 'watching';
  taskUserId?: number;
}

export interface ResolvedTaskViewScope {
  mode: 'mine' | 'all' | 'user' | 'created' | 'watching';
  userId: number | null;
}

/**
 * Срез задач на досках «Разработки», когда запрос его не назвал.
 *
 * Было (GitLab #148): сервер без taskScope брал «мои», а экран досок и MCP
 * (list_boards, board_cards) — «все»; один и тот же GET /api/boards/:id/cards
 * без параметра отдавал другие числа, чем доска на экране и агент. Правило
 * одно на сервер, экран (tasks/task-view-scope.ts, область dev) и MCP: на
 * досках планируют работу команды — по умолчанию все задачи доски; в
 * «Задачах», календаре, обзоре и поиске — мои. Клиенту среза «все» не дают
 * (403 ниже), поэтому ему умолчание — «мои», как раньше.
 */
export function boardTaskScopeDefault(viewer: Pick<Viewer, 'isStaff'>): 'mine' | 'all' {
  return viewer.isStaff === false ? 'mine' : 'all';
}

export async function resolveTaskViewScope(
  viewer: Viewer, options: TaskViewOptions = {},
): Promise<ResolvedTaskViewScope> {
  const mode = options.taskScope ?? 'mine';
  if (!['mine', 'all', 'user', 'created', 'watching'].includes(mode)) {
    throw Object.assign(new Error('Неизвестный срез задач'), { status: 400 });
  }
  if (mode !== 'user' && options.taskUserId != null) {
    throw Object.assign(new Error('Исполнитель выбирается в срезе сотрудника'), { status: 400 });
  }
  if (mode === 'mine') return { mode, userId: viewer.userId };
  if (mode === 'created' || mode === 'watching') {
    if (viewer.isStaff === false) {
      throw Object.assign(new Error('Срезы постановщика и наблюдателя доступны сотрудникам'), { status: 403 });
    }
    return { mode, userId: viewer.userId };
  }
  /*
   * «Все задачи» — снятие личного фильтра исполнения, а не расширение прав:
   * что человеку можно видеть, решает recordReadScopeSql. Срез был только у
   * администраторов, и участники доски «Разработки» не видели задач друг
   * друга (жучки №76, №78). Клиентам срез не нужен — у них свои записи.
   */
  if (mode === 'all') {
    if (viewer.isStaff === false) {
      throw Object.assign(new Error('Срез «Все задачи» доступен сотрудникам'), { status: 403 });
    }
    return { mode, userId: null };
  }
  if (viewer.role !== 'owner' && viewer.role !== 'admin') {
    throw Object.assign(new Error('Просмотр задач конкретного сотрудника доступен администратору'), { status: 403 });
  }
  const id = options.taskUserId;
  if (!Number.isSafeInteger(id) || id == null || id <= 0) {
    throw Object.assign(new Error('Выберите исполнителя'), { status: 400 });
  }
  const acc = await accountId();
  // Удаление пользователя физическое; неактивного сотрудника можно выбрать,
  // чтобы увидеть оставшуюся работу. Чужой аккаунт и клиент не подходят.
  const target = (await pool.query(
    'SELECT id FROM users WHERE account_id = $1 AND id = $2 AND is_staff = true',
    [acc, id],
  )).rows[0];
  if (!target) throw Object.assign(new Error('Сотрудник не найден'), { status: 404, code: 'TASK_SCOPE_USER_NOT_FOUND' });
  return { mode, userId: id };
}

/** AND-фрагмент для records r. Смешанная коллекция сужает только задачи. */
export function taskViewScopeSql(
  scope: ResolvedTaskViewScope, params: unknown[], onlyTasks = false,
): string {
  if (scope.mode === 'all') return '';
  const idx = params.push(scope.userId);
  const executor = scope.mode === 'created' ? `r.author_id = $${idx}`
    : `EXISTS (SELECT 1 FROM record_assignees task_executor
    WHERE task_executor.record_id = r.id AND task_executor.user_id = $${idx}
      AND task_executor.role = '${scope.mode === 'watching' ? 'auditor' : 'assignee'}')`;
  return onlyTasks ? `AND ${executor}` : `AND (
    NOT EXISTS (SELECT 1 FROM object_types task_type
      WHERE task_type.id = r.object_type_id AND task_type.account_id = r.account_id AND task_type.key = 'task')
    OR ${executor})`;
}

/**
 * Исторический AND-фрагмент для среза задач на момент `atParam` (#614).
 * Симметричен `taskViewScopeSql`: «Я постановщик» проверяет постановщика на момент
 * по ленте, «Наблюдаю» — роль auditor на момент, «Мои»/«Сотрудника» — assignee.
 */
export function taskViewScopeAtSql(
  scope: ResolvedTaskViewScope, params: unknown[], atParam: string, onlyTasks = false,
): string {
  if (scope.mode === 'all') return '';
  const userParam = `$${params.push(scope.userId)}`;
  const executor = scope.mode === 'created'
    ? authorAtSql(userParam, atParam)
    : assigneeAtSql(userParam, atParam, scope.mode === 'watching' ? 'auditor' : 'assignee');
  return onlyTasks ? `AND ${executor}` : `AND (
    NOT EXISTS (SELECT 1 FROM object_types task_type
      WHERE task_type.id = r.object_type_id AND task_type.account_id = r.account_id AND task_type.key = 'task')
    OR (${executor}))`;
}
