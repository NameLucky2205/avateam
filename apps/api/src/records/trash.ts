import { pool, tx, type Db } from '../db.js';
import { emit } from '../events.js';
import { accountId } from '../metamodel.js';
import { logTrashAction } from '../records-trash-log.js';
import { can, fieldRuleCache, applyFieldViewRules } from '../permissions.js';
import { deleteVerdict } from '../record-rights.js';
import { readScopeOf } from '../dev/project-access.js';
import { assertMeetingCrmEditor } from '../crm/meetings.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import {
  LIST_SELECT,
  canView,
  recordReadScopeSql,
  recordSelectForViewer,
  recordVisibleTo,
  withRecordActor,
  type Viewer,
} from './scope.js';
import { recordActorFacts, throwUnless } from './rights.js';
import { assigneesOfMany } from './assignees.js';

/** Версия цели меняется и при восстановлении, чтобы старый черновик не затёр результат. */
async function bumpOwnedGoalRevision(c: Db, id: number, viewer: Viewer): Promise<void> {
  const updated = await c.query(
    `UPDATE dev_goals g SET revision=revision+1 FROM users u
      WHERE g.record_id=$1 AND g.owner_id=$2 AND u.id=g.owner_id AND u.account_id=g.account_id
        AND u.status='active' AND u.kind='staff' AND u.type='user'
        AND NOT EXISTS (SELECT 1 FROM record_assignees a WHERE a.record_id=g.record_id AND a.user_id=$2 AND a.role='auditor')`,
    [id, viewer.userId],
  );
  if (!updated.rowCount) throw Object.assign(new Error('Только владелец цели может удалить или восстановить её'), { status: 403 });
}

/** Удалить запись: RBAC can-delete + видимость. МЯГКОЕ удаление — ставим метку
 *  deleted_at, строка остаётся на месте (ссылки других записей на project/
 *  counterparty/parent не рвутся, восстановление тривиально). Настоящий DELETE —
 *  в воркере, не раньше чем через 30 дней (worker.ts: sweepDeletedRecords). */
export async function deleteRecord(id: number, viewer: Viewer): Promise<void> {
  return withRecordActor(viewer.userId, () => deleteRecordInPermissionContext(id, viewer));
}

async function deleteRecordInPermissionContext(id: number, viewer: Viewer): Promise<void> {
  const row = (await pool.query(
    `SELECT ot.id AS "otId", ot.key AS "otKey"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1 AND r.deleted_at IS NULL`, [id]
  )).rows[0] as { otId: number; otKey: string } | undefined;
  if (!row) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  if (!(await recordVisibleTo(id, viewer))) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  if (row.otKey === 'meeting') await assertMeetingCrmEditor(id, viewer.userId);
  // Задачу удаляет только постановщик или администратор (жучок №231): право
  // удаления типа у участника есть, и исполнитель отправлял чужую задачу в
  // Корзину. Остальным — «Поставить на удаление» (records-delete-request.ts).
  const facts = await recordActorFacts(id, viewer.userId);
  if (!facts) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  throwUnless(deleteVerdict({ ...facts.actor, accountRole: viewer.role }, {
    isTask: row.otKey === 'task', canDeleteType: await can(row.otKey, viewer.role, 'delete'),
  }));
  if (row.otKey === 'ticket') await assertMayHandleTicket(id, { userId: viewer.userId, role: viewer.role });
  const acc = await accountId();
  await tx(async (c) => {
    if (row.otKey === 'goal') await bumpOwnedGoalRevision(c, id, viewer);
    await c.query('UPDATE records SET deleted_at = now() WHERE id=$1', [id]);
    await logTrashAction(c, id, viewer.userId, 'deleted');
    await emit(c, {
      accountId: acc, aggregateType: 'record', aggregateId: id, type: 'record.deleted',
      payload: { recordId: id }, actorId: viewer.userId,
    });
  });
}

/**
 * Восстановить запись из Корзины: то же право, что на удаление (can-delete по
 * типу), видимость — как canView, но БЕЗ фильтра по deleted_at (getRecord/
 * recordVisibleTo его отсекают намеренно). 404, если запись не найдена или не
 * в Корзине — тот же код, что и «нет прав видеть», чтобы не палить чужие id.
 */
export async function restoreRecord(id: number, viewer: Viewer): Promise<void> {
  return withRecordActor(viewer.userId, () => restoreRecordInPermissionContext(id, viewer));
}

async function restoreRecordInPermissionContext(id: number, viewer: Viewer): Promise<void> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT r.id, ot.key AS "otKey", r.team_id AS "teamId", r.author_id AS "authorId",
            r.project_id AS "projectId", r.deleted_at AS "deletedAt"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2`, [id, acc]
  )).rows[0] as
    | { id: number; otKey: string; teamId: number | null; authorId: number | null; projectId: number | null; deletedAt: string | null }
    | undefined;
  if (!row || row.deletedAt == null) throw Object.assign(new Error('Запись не найдена в Корзине'), { status: 404 });
  if (viewer.role === 'member' && !(await can(row.otKey, 'member', 'view'))) {
    throw Object.assign(new Error('Запись не найдена в Корзине'), { status: 404 });
  }
  if (!(await canView(row, viewer))) throw Object.assign(new Error('Запись не найдена в Корзине'), { status: 404 });
  // Права на восстановление совпадают с правами на удаление (#497):
  // проверяем организатора встречи, deleteVerdict (наблюдатель, постановщик задачи,
  // can_delete по типу) и исполнителя чужого обращения.
  if (row.otKey === 'meeting') await assertMeetingCrmEditor(id, viewer.userId);
  const facts = await recordActorFacts(id, viewer.userId);
  if (!facts) throw Object.assign(new Error('Запись не найдена в Корзине'), { status: 404 });
  throwUnless(deleteVerdict({ ...facts.actor, accountRole: viewer.role }, {
    isTask: row.otKey === 'task',
    canDeleteType: await can(row.otKey, viewer.role, 'delete'),
    action: 'restore',
  }));
  if (row.otKey === 'ticket') await assertMayHandleTicket(id, { userId: viewer.userId, role: viewer.role });
  await tx(async (c) => {
    if (row.otKey === 'goal') await bumpOwnedGoalRevision(c, id, viewer);
    // Вернули из Корзины — значит, запись нужна: просьба удалить её снята.
    const updated = await c.query(
      'UPDATE records SET deleted_at = NULL, delete_requested_at = NULL, delete_requested_by = NULL WHERE id=$1 AND account_id=$2 AND deleted_at IS NOT NULL RETURNING id',
      [id, acc],
    );
    if ((updated.rowCount ?? updated.rows.length) === 0) {
      throw Object.assign(new Error('Запись не найдена в Корзине'), { status: 404 });
    }
    // Кто и когда вернул — строкой ленты, а не только доменным событием (GitLab #105).
    await logTrashAction(c, id, viewer.userId, 'restored');
    await emit(c, {
      accountId: acc, aggregateType: 'record', aggregateId: id, type: 'record.restored',
      payload: { recordId: id }, actorId: viewer.userId,
    });
  });
}

/** В фильтр попадают только типы, среди которых есть доступные читателю удалённые записи. */
export async function listTrashTypes(viewer: Viewer): Promise<Array<{ key: string; name: string }>> {
  const params: unknown[] = [await accountId()];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  return (await pool.query(
    `SELECT DISTINCT ot.key, ot.name FROM records r
       JOIN object_types ot ON ot.id=r.object_type_id AND ot.account_id=r.account_id
      WHERE r.account_id=$1 AND r.deleted_at IS NOT NULL ${scope}
      ORDER BY ot.name, ot.key`, params
  )).rows;
}

/**
 * Список Корзины: та же RBAC-видимость по строкам, что у cross-type поиска
 * (buildSearchWhere без objectTypeKey) — типы без can_view('view') не протекают
 * в Корзину через авторство/команду/исполнительство. Одна Корзина на все типы,
 * сортировка по свежести удаления; лимит — защита от отдачи всей истории разом.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function listTrash(viewer: Viewer, opts?: { q?: string; type?: string; limit?: number; before?: { at: string; id: number } }): Promise<any[]> {
  const acc = await accountId();
  const params: unknown[] = [acc];
  // Видимость — списками один раз (readScopeOf), как в реестрах. Без них условие
  // строилось рекурсивным обходом проектов в самой записи и в каждой из четырёх
  // подписей связей: Корзина отвечала ~570 мс даже владельцу (прод, 10.11.2026).
  const readScope = await readScopeOf(viewer);
  const scope = recordReadScopeSql(viewer, params, readScope);
  // Списочная выборка, как у реестров: Корзине не нужны тяжёлые остатки импорта
  // в data (описание из Planfix и т. п.), экран показывает только название и тип.
  const select = recordSelectForViewer(LIST_SELECT, viewer, params, readScope);
  let filters = '';
  if (opts?.type) filters += ` AND ot.key=$${params.push(opts.type)}`;
  const q = opts?.q?.trim();
  if (q) {
    // strpos ищет буквальную подстроку, включая %, _ и обратную косую черту.
    const title = `strpos(lower(r.title), lower($${params.push(q)}::text)) > 0`;
    const id = Number(q.match(/^(?:№|#|ava-)?\s*(\d+)$/i)?.[1]);
    const byId = Number.isSafeInteger(id) && id > 0 ? ` OR r.id=$${params.push(id)}::bigint` : '';
    filters += ` AND (${title}${byId})`;
  }
  const before = opts?.before;
  const cursor = before
    ? ` AND (r.deleted_at, r.id) < ($${params.push(before.at)}::timestamptz, $${params.push(before.id)}::bigint)`
    : '';
  params.push(Math.min(500, Math.max(1, Math.trunc(opts?.limit ?? 200))));
  // Имя берём из последнего действия удаления только для уже видимых строк этой страницы.
  const rows = (await pool.query(
    `SELECT page.*, actor.name AS "deletedByName",
            to_char(page."deletedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "trashCursorAt"
       FROM (
         ${select} WHERE r.account_id=$1 AND r.deleted_at IS NOT NULL ${scope}${filters}${cursor}
         ORDER BY r.deleted_at DESC, r.id DESC LIMIT $${params.length}
       ) page
       LEFT JOIN LATERAL (
         SELECT NULLIF(btrim(concat_ws(' ', u.name, u.surname)), '') AS name
           FROM record_actions a
           LEFT JOIN users u ON u.id=a.author_id AND u.account_id=$1
          WHERE a.record_id=page.id AND a.type='system' AND NOT a.is_deleted AND NOT a.is_hidden
            AND a.created_at=page."deletedAt" AND NOT (a.payload ? 'mergedFrom')
            AND a.payload->>'kind'='trash' AND a.payload->>'action'='deleted'
          ORDER BY a.id DESC LIMIT 1
       ) actor ON true
       ORDER BY page."deletedAt" DESC, page.id DESC`,
    params
  )).rows;
  const assigneeMap = await assigneesOfMany(rows.map((r) => r.id));
  // Корзина отдаёт ту же карточку, что и список: скрытые от роли поля вырезаются
  // и здесь — иначе удалить сделку значило бы раскрыть её «Интерес».
  const getRules = fieldRuleCache(viewer.role);
  for (const r of rows) {
    r.assignees = assigneeMap.get(r.id) ?? [];
    r.data = applyFieldViewRules(await getRules(r.objectTypeId), r.data);
  }
  return rows;
}
