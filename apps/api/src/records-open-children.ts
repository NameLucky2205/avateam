import type { TaskReturnReason } from '@avateam/shared';
import type pg from 'pg';
import { pool, tx } from './db.js';
import { assertMayChangeTask, recordReadScopeSql, setStatusInTransaction, type Viewer } from './records.js';
import { withRecordActor } from './records/scope.js';
import { can } from './permissions.js';
import { assertMayHandleTicket } from './helpdesk/rights.js';
import { assertMeetingCrmEditor } from './crm/meetings.js';
import { effectiveCompletionPolicy, loadCompletionPolicies, openChecklistCount } from './task-completion-policy.js';
import { primaryBoardCascadeRules } from './record-cascade.js';
import type { TaskResolution } from './dev/task-resolution.js';
import {
  OPEN_CHILDREN_CODE, closesRecord, finalStatusKey, openChildrenMessage, type OpenChild,
} from './open-children-rules.js';
import { t } from '@avateam/shared';

/*
 * Закрыть задачу с открытыми подзадачами — только с явным согласием.
 *
 * Жучки №124, №128: родитель закрывался, подзадачи оставались «Новыми».
 * Вопрос «завершить их вместе с этой задачей?» встал в карточку, задачник и
 * быструю карточку (apps/web/src/records/close-children.ts), но это был
 * вопрос браузера: перетаскивание на доске, кнопки процесса, MCP и пакетная
 * смена статуса закрывали родителя молча (жучок №226, QA 19.10.2026).
 *
 * Теперь решает сервер: переход в завершающий статус при открытых подзадачах
 * без флага closeChildren — 409 с кодом open_children (экран спрашивает и
 * повторяет с флагом). С флагом подзадачи закрываются первыми — тем же
 * статусом, если тип тот же, иначе «Выполнена» или первым завершающим статусом
 * их типа — и каждую проверяют теми же правами, что и родителя: подзадача,
 * которую человеку менять нельзя, родителя закрыть не даёт.
 */

export { OPEN_CHILDREN_CODE } from './open-children-rules.js';

/** Пул или транзакция вызывающего: только простые текстовые запросы. */
interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

async function openChildrenOf(
  q: Queryable, recordId: number, viewer: Viewer | null, accountId?: number | null,
): Promise<OpenChild[]> {
  const params: unknown[] = [recordId];
  const accountSql = accountId != null ? ` AND r.account_id = $${params.push(accountId)}` : '';
  const visibleSql = viewer ? `(TRUE ${recordReadScopeSql(viewer, params)})` : 'TRUE';
  const rows = (await q.query(
    `SELECT r.id, r.title, ot.key AS "typeKey", ot.status_set_id AS "statusSetId", ${visibleSql} AS visible
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.parent_id = $1${accountSql} AND r.deleted_at IS NULL AND s.active IS DISTINCT FROM false
      ORDER BY r.id`,
    params
  )).rows as OpenChild[];
  return rows.map((r) => ({ ...r, id: Number(r.id), statusSetId: Number(r.statusSetId), visible: r.visible === true }));
}

/** Каким статусом закрыть каждую подзадачу; null — у типа подзадачи нет завершающего статуса. */
async function childTargets(
  q: Queryable, parentTypeKey: string, parentTargetKey: string, children: readonly OpenChild[]
): Promise<Array<{ child: OpenChild; key: string | null }>> {
  const bySet = new Map<number, string | null>();
  const out: Array<{ child: OpenChild; key: string | null }> = [];
  for (const child of children) {
    if (child.typeKey === parentTypeKey) { out.push({ child, key: parentTargetKey }); continue; }
    if (!bySet.has(child.statusSetId)) {
      const statuses = (await q.query(
        'SELECT key, active FROM statuses WHERE status_set_id = $1 ORDER BY position, id', [child.statusSetId]
      )).rows as Array<{ key: string; active: boolean }>;
      bySet.set(child.statusSetId, finalStatusKey(statuses));
    }
    out.push({ child, key: bySet.get(child.statusSetId) ?? null });
  }
  return out;
}

const conflict = (message: string, code?: string): Error =>
  Object.assign(new Error(message), { status: 409, ...(code ? { code } : {}) });

interface SettleOptions {
  silent?: boolean;
  /** Согласие закрыть открытые подзадачи (и их подзадачи) вместе с записью. */
  closeChildren?: boolean;
  /** Транзакция вызывающего: подзадачи закрываются в ней, вместе с записью. */
  client?: pg.PoolClient;
  /** Комментарий перехода — тот же у подзадач, если процесс его требует. */
  comment?: string;
  /** Идентификатор актора, если viewer не передан (например, системный перенос). */
  actorId?: number | null;
}

/** Правило касается задач: у обращений и сделок подзадачи — другое (поддержка, этапы). */
const GUARDED_TYPES: ReadonlySet<string> = new Set(['task']);

/** Вправе ли смотрящий закрыть подзадачу: видна, право правки её типа, правило задачи, обращение. */
async function assertMayCloseChild(child: OpenChild, viewer: Viewer): Promise<void> {
  if (!child.visible) {
    throw conflict('Среди подзадач есть недоступная вам — закрыть задачу вместе с ней может её постановщик или администратор');
  }
  const name = `«${child.title?.trim() || `#${child.id}`}»`;
  try {
    if (!(await can(child.typeKey, viewer.role, 'edit'))) {
      throw Object.assign(new Error('редактирование записей этого типа запрещено'), { status: 403 });
    }
    if (child.typeKey === 'meeting') await assertMeetingCrmEditor(child.id, viewer.userId);
    await assertMayChangeTask(child.id, viewer.userId);
    await assertMayHandleTicket(child.id, { userId: viewer.userId, role: viewer.role });
  } catch (e) {
    const reason = e instanceof Error ? e.message : 'нет прав';
    throw Object.assign(new Error(t('Подзадачу {v0} вам не закрыть: {v1}', { v0: name, v1: reason })), { status: 403 });
  }
}

/**
 * Перед переходом записи в statusKey: открытые подзадачи — отказ (409
 * open_children) или, с closeChildren, их закрытие — сначала подзадачи
 * подзадач, затем сами подзадачи (вглубь), с теми же правами и тем же
 * комментарием перехода. Закрытие идёт в транзакции вызывающего или своей:
 * отказ на любой подзадаче откатывает все.
 */
export async function settleOpenChildren(
  recordId: number, statusKey: string, viewer: Viewer | null, opts: SettleOptions = {},
): Promise<void> {
  const q: Queryable = opts.client ?? pool;
  const head = (await q.query(
    `SELECT ot.key AS "typeKey", cur.active AS "currentActive", r.account_id AS "accountId", r.project_id AS "projectId", r.data,
            (SELECT s.active FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = $2) AS "targetActive"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses cur ON cur.id = r.status_id
      WHERE r.id = $1`,
    [recordId, statusKey]
  )).rows[0] as { typeKey: string; currentActive: boolean | null; targetActive: boolean | null;
    accountId: number; projectId: number | null; data: unknown } | undefined;
  if (!head || !GUARDED_TYPES.has(head.typeKey) || !closesRecord(head.currentActive, head.targetActive)) return;

  const policy = effectiveCompletionPolicy(await loadCompletionPolicies(q, head.accountId), head.typeKey, head.projectId);
  const unchecked = openChecklistCount(head.data);
  if (unchecked && policy.checklist === 'block') {
    throw conflict(`Осталось пунктов чек-листа: ${unchecked}. Завершите их перед закрытием задачи`, 'open_checklist');
  }

  const open = await openChildrenOf(q, recordId, viewer, head.accountId);
  if (!open.length) return;
  if (policy.children === 'allow') return;
  if (policy.children === 'block') {
    throw conflict('Правило типа или проекта запрещает закрывать задачу с открытыми подзадачами. Сначала завершите подзадачи', 'blocked_children');
  }
  // Единое правило для карточки и доски (GitLab #334): если на основной доске
  // включено auto_close_children, открытые подзадачи закрываются автоматически
  // без запроса closeChildren; иначе сохраняем проверку согласия.
  const boardRules = opts.closeChildren ? null : await primaryBoardCascadeRules(q, recordId);
  const effectiveCloseChildren = opts.closeChildren === true || boardRules?.autoCloseChildren === true;
  if (!effectiveCloseChildren) throw conflict(openChildrenMessage(open), OPEN_CHILDREN_CODE);
  if (!opts.client) {
    await tx((c) => settleOpenChildren(recordId, statusKey, viewer, { ...opts, closeChildren: effectiveCloseChildren, client: c }));
    return;
  }

  const c = opts.client;
  const targets = await childTargets(c, head.typeKey, statusKey, open);
  for (const { child, key } of targets) {
    if (viewer) await assertMayCloseChild(child, viewer);
    if (!key) {
      throw conflict(`У подзадачи «${child.title?.trim() || `#${child.id}`}» нет завершающего статуса — закройте её вручную. Ничего не изменено.`);
    }
  }
  const actorId = viewer?.userId ?? opts.actorId ?? null;
  const statusOpts = {
    ...(viewer ? { role: viewer.role } : {}),
    ...(opts.comment ? { comment: opts.comment } : {}),
    ...(opts.silent ? { silent: true } : {}),
  };
  for (const { child, key } of targets) {
    await settleOpenChildren(child.id, key!, viewer, { ...opts, closeChildren: effectiveCloseChildren, client: c });
    // cascadeFrom — след «закрыта вместе с родительской #…» в ленте подзадачи
    // (record-cascade.ts, GitLab #116): каскад по согласию closeChildren или
    // правилу доски auto_close_children — тот же каскад, что и из браузера.
    await setStatusInTransaction(c, child.id, key!, actorId, { ...statusOpts, cascadeFrom: recordId });
  }
}

/**
 * Сменить статус записи вместе с открытыми подзадачами — одной транзакцией:
 * если процесс не пустит саму запись (граф переходов, роль, комментарий),
 * подзадачи тоже останутся как были. Для статуса, кнопки и MCP set_status.
 */
export async function setStatusClosingChildren(
  recordId: number, statusKey: string, viewer: Viewer,
  opts: {
    closeChildren?: boolean;
    comment?: string;
    silent?: boolean;
    cascadeFrom?: number;
    resolution?: TaskResolution;
    returnReason?: TaskReturnReason;
    returnNote?: string;
  } = {},
): Promise<void> {
  return withRecordActor(viewer.userId, async () => {
    const { cascadeFrom, resolution, returnReason, returnNote, ...settle } = opts;
    await tx(async (c) => {
      await settleOpenChildren(recordId, statusKey, viewer, { ...settle, client: c });
      await setStatusInTransaction(c, recordId, statusKey, viewer.userId, {
        role: viewer.role,
        ...(opts.silent ? { silent: true } : {}),
        ...(opts.comment ? { comment: opts.comment } : {}),
        ...(cascadeFrom != null ? { cascadeFrom } : {}),
        ...(resolution ? { resolution } : {}),
        ...(returnReason ? { returnReason } : {}),
        ...(returnNote !== undefined ? { returnNote } : {}),
      });
    });
  });
}
