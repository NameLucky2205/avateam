/**
 * След каскадного закрытия в ленте подзадачи.
 *
 * Было (GitLab #116, QA 19.10.2026): родителя закрыли вместе с открытой
 * подзадачей — и в ленте подзадачи осталось только «сменил статус: Новая →
 * Выполнена» от имени человека, который её не открывал. Через неделю не понять,
 * закрыли её по делу или заодно с родителем.
 *
 * Стало: смена статуса с cascadeFrom пишет в ленту подзадачи строку «закрыта
 * вместе с #родитель». Строка пишется в той же транзакции, что и смена
 * статуса: статус не сменился — следа нет.
 *
 * Подпись проверяется: cascadeFrom должен быть родителем этой записи. Иначе
 * через пакетную смену статуса можно было бы вписать в чужую ленту ложное
 * «закрыта вместе с …».
 */
import type pg from 'pg';
import { finalStatusKey } from './open-children-rules.js';
import { effectiveCompletionPolicy, loadCompletionPolicies, openChecklistCount } from './task-completion-policy.js';
import { t } from '@avateam/shared';

interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Настройки автозакрытия родителя и подзадач на основной доске записи (GitLab #334). */
export interface BoardCascadeRules {
  autoCloseParent: boolean;
  autoCloseChildren: boolean;
}

export const AUTO_CLOSE_PARENT_COMMENT =
  'Все подзадачи закрыты — родитель закрыт автоматически по правилу доски';

const AUTO_CLOSE_MAX_DEPTH = 16;

/**
 * Прочитать правила автозакрытия основной доски записи.
 * Основной считается запись с is_primary = TRUE, при равенстве — самая ранняя по id.
 */
export async function primaryBoardCascadeRules(q: Queryable, recordId: number): Promise<BoardCascadeRules> {
  const row = (await q.query(
    `SELECT b.auto_close_parent AS "autoCloseParent",
            b.auto_close_children AS "autoCloseChildren"
       FROM record_locations rl
       JOIN boards b ON b.id = rl.board_id AND b.account_id = rl.account_id AND b.archived_at IS NULL
      WHERE rl.record_id = $1
      ORDER BY rl.is_primary DESC, rl.id ASC
      LIMIT 1`,
    [recordId],
  )).rows[0] as { autoCloseParent?: boolean; autoCloseChildren?: boolean } | undefined;
  return {
    autoCloseParent: row?.autoCloseParent === true,
    autoCloseChildren: row?.autoCloseChildren === true,
  };
}

export interface AutoCloseParentOptions {
  accountId: number;
  parentId: number;
  triggerChildId: number;
  actorId: number | null;
  visited: ReadonlySet<number>;
  transitionParent: (parentId: number, statusKey: string, nextVisited: ReadonlySet<number>) => Promise<void>;
}

/**
 * Автозакрытие родительской задачи, когда закрыта последняя открытая подзадача
 * и на основной доске родителя включено правило auto_close_parent (GitLab #334).
 *
 * Требует:
 * - родитель — открытая не удалённая задача;
 * - на основной доске родителя auto_close_parent = TRUE;
 * - все неудалённые подзадачи родителя закрыты (openCount = 0) и хотя бы одна
 *   выполнена (не только отменены, doneCount >= 1).
 *
 * Защита от циклов: visited + верхний порог глубины AUTO_CLOSE_MAX_DEPTH.
 */
export async function maybeAutoCloseParent(
  c: pg.PoolClient,
  opts: AutoCloseParentOptions,
): Promise<boolean> {
  if (opts.visited.has(opts.parentId) || opts.visited.size >= AUTO_CLOSE_MAX_DEPTH) {
    return false;
  }

  const parent = (await c.query(
    `SELECT r.id, ot.key AS "typeKey", ot.status_set_id AS "statusSetId", s.active AS "statusActive",
            r.project_id AS "projectId", r.data->'checklist' AS checklist
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL
        FOR UPDATE OF r`,
    [opts.parentId, opts.accountId],
  )).rows[0] as {
    id: number; typeKey: string; statusSetId: number; statusActive: boolean | null;
    projectId: number | null; checklist: unknown;
  } | undefined;
  if (!parent || parent.typeKey !== 'task' || parent.statusActive === false) return false;

  const rules = await primaryBoardCascadeRules(c, opts.parentId);
  if (!rules.autoCloseParent) return false;

  const counts = (await c.query(
    `SELECT COUNT(*) FILTER (WHERE s.active IS DISTINCT FROM false)::int AS "openCount",
            COUNT(*) FILTER (WHERE s.active = false AND s.key IS DISTINCT FROM 'cancelled')::int AS "doneCount"
       FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.parent_id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL`,
    [opts.parentId, opts.accountId],
  )).rows[0] as { openCount?: number; doneCount?: number } | undefined;
  if (Number(counts?.openCount ?? 0) > 0 || Number(counts?.doneCount ?? 0) < 1) {
    return false;
  }

  // Запрет действует и при автоматическом переходе. Последняя подзадача
  // при этом завершается, а обязательные пункты остаются у родителя.
  if (openChecklistCount(parent)) {
    const policies = await loadCompletionPolicies(c, opts.accountId);
    if (effectiveCompletionPolicy(policies, parent.typeKey, parent.projectId).checklist === 'block') return false;
  }

  const statuses = (await c.query(
    'SELECT key, active FROM statuses WHERE status_set_id = $1 ORDER BY position, id',
    [parent.statusSetId],
  )).rows as Array<{ key: string; active: boolean }>;
  const targetKey = finalStatusKey(statuses);
  if (!targetKey) return false;

  const nextVisited = new Set(opts.visited);
  nextVisited.add(opts.parentId);
  await opts.transitionParent(opts.parentId, targetKey, nextVisited);

  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [
      opts.parentId,
      opts.actorId,
      AUTO_CLOSE_PARENT_COMMENT,
      JSON.stringify({ kind: 'cascade', action: 'auto_closed_parent', triggerChildId: opts.triggerChildId }),
    ],
  );
  return true;
}

export async function logCascadeClose(
  c: pg.PoolClient, childId: number, parentId: number, actorId: number | null,
): Promise<void> {
  const parent = (await c.query(
    `SELECT p.id, p.title FROM records ch JOIN records p ON p.id = ch.parent_id
      WHERE ch.id = $1 AND p.id = $2 AND p.account_id = ch.account_id`,
    [childId, parentId],
  )).rows[0] as { id: number; title: string | null } | undefined;
  if (!parent) {
    throw Object.assign(
      new Error(t('Запись #{v0} не подзадача #{v1} — закрыть её вместе с ним нельзя', { v0: childId, v1: parentId })),
      { status: 400 },
    );
  }
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [childId, actorId, `закрыта вместе с родительской #${parent.id} «${parent.title || 'без названия'}»`,
     JSON.stringify({ kind: 'cascade', action: 'closed_with_parent', parentId: parent.id })],
  );
}
