import type pg from 'pg';
import { assertAssignableUsers } from '../assignee-validation.js';
import { pool, tx, type Db } from '../db.js';
import { emit } from '../events.js';
import { accountId } from '../metamodel.js';
import { notify } from '../notifications.js';
import { displayNameSql } from '../user-name.js';
import { assignedNotice, assigneeChangeText, planRoleAssignment, type AssigneeRole } from '../record-roles.js';
import { removeMemberVerdict } from '../record-rights.js';
import {
  lookupProjectUserDisplayName,
  recordProjectHistoryEvent,
} from '../dev/project-history-log.js';
import { withRecordActor } from './scope.js';
import { assertMayChangeTask, recordActorFacts, throwUnless } from './rights.js';

export type { AssigneeRole };

export interface RecordAssignee {
  id: number;
  name: string;
  role: string;
}

/**
 * Записан ли пользователь на ЭТУ запись как auditor (record_assignees.role='auditor').
 *
 * ДЫРА RBAC (docs/plan-vs-singularity.md §1.2): роль auditor существовала в
 * схеме (0001_metamodel.sql) и в UI как выбор при назначении, но нигде не
 * ограничивала правку — мутации проверялись только через can(type, accountRole,
 * 'edit'), то есть по роли АККАУНТА (owner/admin/member), а не по тому, кем
 * человек назначен на КОНКРЕТНУЮ запись. Auditor — осознанное понижение прав до
 * «только читает» именно для этой записи, и оно должно действовать независимо
 * от роли аккаунта и от других его связей с записью (команда/авторство) —
 * иначе owner/admin, назначенный наблюдателем, продолжил бы всё мочь.
 *
 * Используется единой точкой в server.ts (app.use('/api/records/:id', ...))
 * на все мутирующие методы под этим префиксом — новый роут не может забыть
 * проверку, потому что она не в роуте.
 */
export async function isRecordAuditor(recordId: number, userId: number): Promise<boolean> {
  const row = await pool.query(
    `SELECT 1 FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'`,
    [recordId, userId]
  );
  return (row.rowCount ?? 0) > 0;
}

/*
 * Имя исполнителя — общей подписью (user-name.ts). Склейка «имя || фамилия»
 * давала NULL у пользователя без фамилии («Иван»): в списке пустое место, в
 * выгрузке пропуск (жучок №136).
 *
 * Порядок — по номеру назначения (миграция 0303, GitLab #337): первый
 * исполнитель в ответе — тот, кого назначили первым, и карточка задачи
 * помечает его отвечающим. Без ORDER BY первым оказывался кто угодно.
 */
export async function assigneesOf(recordId: number): Promise<RecordAssignee[]> {
  return (await pool.query<RecordAssignee>(
    `SELECT u.id, ${displayNameSql('u')} AS name, ra.role
     FROM record_assignees ra JOIN users u ON u.id = ra.user_id WHERE ra.record_id=$1
     ORDER BY ra.assigned_seq`, [recordId]
  )).rows;
}

/** Исполнители пачкой для набора записей (1 запрос вместо N) — против N+1 в списках/поиске. */
export async function assigneesOfMany(recordIds: number[]): Promise<Map<number, RecordAssignee[]>> {
  const map = new Map<number, RecordAssignee[]>();
  if (!recordIds.length) return map;
  const rows = (await pool.query(
    `SELECT ra.record_id AS "recordId", u.id, ${displayNameSql('u')} AS name, ra.role
       FROM record_assignees ra JOIN users u ON u.id = ra.user_id
      WHERE ra.record_id = ANY($1::bigint[])
      ORDER BY ra.assigned_seq`,
    [recordIds]
  )).rows as { recordId: number; id: number; name: string; role: string }[];
  for (const r of rows) {
    const list = map.get(r.recordId) ?? [];
    list.push({ id: r.id, name: r.name, role: r.role });
    map.set(r.recordId, list);
  }
  return map;
}

/**
 * id исполнителей и наблюдателей записи, исключая указанного пользователя:
 * им уходят уведомления о смене статуса и новом комментарии. Наблюдатель для
 * того и ставится — знать, что с задачей происходит, не меняя её (жучок №113,
 * предложение №182). Участников (операторов линии обращения) не будим.
 * Работает в переданной транзакции — для атомарной отправки уведомлений.
 */
export async function watcherUserIds(c: pg.PoolClient, recordId: number, exceptUserId?: number): Promise<number[]> {
  const rows = (await c.query(
    `SELECT DISTINCT user_id AS "userId" FROM record_assignees WHERE record_id=$1 AND role IN ('assignee','auditor')`,
    [recordId]
  )).rows as { userId: number }[];
  return rows.map((r) => r.userId).filter((uid) => uid !== exceptUserId);
}

/**
 * Записать смену исполнителя в историю записи.
 *
 * Назначения и снятия не фиксировались вовсе: по карточке нельзя было понять,
 * кто держал задачу и когда её перекинули. Для отчёта о загрузке людей это
 * основной источник, и задним числом он не восстанавливается.
 */
async function logAssigneeChange(
  recordId: number, userId: number, role: string, action: 'added' | 'removed', actorId?: number | null,
  db: Db = pool,
): Promise<void> {
  const name = (await db.query('SELECT name FROM users WHERE id=$1', [userId])).rows[0] as
    { name: string | null } | undefined;
  const label = name?.name ?? `Пользователь ${userId}`;
  await db.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1,$2,'system',$3,$4::jsonb)`,
    [
      recordId, actorId ?? null,
      // Наблюдателя лента называла «исполнителем» (жучок №113, record-roles.ts).
      assigneeChangeText(role, action, label),
      JSON.stringify({ kind: 'assignee', action, userId, role }),
    ]
  );
}

/**
 * Можно ли снять людей с записи (жучок №229). removeIds — кого снимают,
 * role — какую роль (undefined — все), addedAfter — сколько исполнителей
 * добавят тем же действием (MCP set_assignees сначала добавляет). Читает
 * через q — под блокировкой записи, если снимают в транзакции.
 */
export async function assertMayRemoveMembers(
  q: { query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }> },
  recordId: number, actorId: number, removeIds: readonly number[], role: AssigneeRole | undefined, addedAfter = 0,
): Promise<void> {
  const facts = await recordActorFacts(recordId, actorId);
  if (!facts) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  const rows = (await q.query(
    `SELECT ra.user_id AS "userId", ra.role::text AS role, u.status FROM record_assignees ra JOIN users u ON u.id=ra.user_id WHERE ra.record_id=$1`, [recordId]
  )).rows as { userId: number; role: string; status: string }[];
  const removed = (r: { userId: number; role: string }): boolean =>
    removeIds.includes(Number(r.userId)) && (role === undefined || r.role === role);
  const remainingAssignees = rows.filter((r) => !removed(r) && r.role !== 'auditor' && r.status !== 'blocked').length + addedAfter;
  for (const targetUserId of removeIds) {
    throwUnless(removeMemberVerdict(facts.actor, {
      isTask: facts.typeKey === 'task',
      requiresAssignee: facts.typeKey === 'task' && !facts.isDev,
      targetUserId,
      removesWorker: rows.some((r) => Number(r.userId) === targetUserId && removed(r) && r.role !== 'auditor'),
      remainingAssignees,
    }));
  }
}

/**
 * Назначить исполнителя/участника/наблюдателя записи. Возвращает обновлённый список.
 * actorId — кто назначает (для уведомления; самоназначение не уведомляется).
 *
 * Наблюдатель на записи только читает (server.ts), поэтому правила назначения
 * — в planRoleAssignment: себя и исполнителя наблюдателем не ставим, а
 * наблюдателя, ставшего исполнителем, от отметки освобождаем (жучок №113).
 */
export async function addAssignee(
  recordId: number, userId: number, role: AssigneeRole, actorId?: number | null
): Promise<RecordAssignee[]> {
  return withRecordActor(actorId, () => addAssigneeInPermissionContext(recordId, userId, role, actorId));
}

async function primaryProjectAssigneeId(db: Db, recordId: number, acc: number, fallbackAuthorId: number | null): Promise<number | null> {
  const row = (await db.query<{ id: number }>(
    `SELECT u.id
       FROM record_assignees ra
       JOIN users u ON u.id = ra.user_id AND u.account_id = $2
      WHERE ra.record_id = $1 AND ra.role = 'assignee' AND u.status <> 'blocked'
      ORDER BY ra.assigned_seq ASC
      LIMIT 1`,
    [recordId, acc],
  )).rows[0];
  return row ? Number(row.id) : fallbackAuthorId;
}

async function logProjectOwnerChange(
  db: Db, acc: number, recordId: number, actorId: number | null,
  beforeId: number | null, fallbackAuthorId: number | null,
): Promise<void> {
  const afterId = await primaryProjectAssigneeId(db, recordId, acc, fallbackAuthorId);
  if (beforeId === afterId) return;
  const beforeName = await lookupProjectUserDisplayName(db, acc, beforeId);
  const afterName = await lookupProjectUserDisplayName(db, acc, afterId);
  await recordProjectHistoryEvent(db, {
    accountId: acc,
    projectId: recordId,
    actorId,
    kind: 'owner_change',
    payload: { beforeId, beforeName, afterId, afterName, field: 'assignee' },
  });
}

async function addAssigneeInPermissionContext(
  recordId: number, userId: number, role: AssigneeRole, actorId?: number | null
): Promise<RecordAssignee[]> {
  await assertMayChangeTask(recordId, actorId ?? null);
  const acc = await accountId();
  const rec = (await pool.query(
    `SELECT r.title, ot.key AS "typeKey"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1`,
    [recordId]
  )).rows[0] as { title: string; typeKey: string } | undefined;
  if (!rec) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  await assertAssignableUsers(acc, [userId], { role });
  const currentRoles = ((await pool.query(
    'SELECT role FROM record_assignees WHERE record_id=$1 AND user_id=$2', [recordId, userId]
  )).rows as { role: string }[]).map((r) => r.role);
  const plan = planRoleAssignment({ role, userId, actorId: actorId ?? null, currentRoles });
  if (!plan.ok) throw Object.assign(new Error(plan.error), { status: plan.status });
  if (currentRoles.includes(role)) return assigneesOf(recordId);
  const isProjectOwnerRole = rec.typeKey === 'project' && role === 'assignee';
  const inserted = await tx(async (c) => {
    if (plan.dropAuditor) {
      await c.query(`DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'`, [recordId, userId]);
      await logAssigneeChange(recordId, userId, 'auditor', 'removed', actorId, c);
    }
    let before: number | null = null;
    let authorId: number | null = null;
    if (isProjectOwnerRole) {
      const row = (await c.query<{ authorId: number | null }>(
        'SELECT author_id AS "authorId" FROM records WHERE id=$1 FOR UPDATE', [recordId],
      )).rows[0];
      authorId = row?.authorId == null ? null : Number(row.authorId);
      before = await primaryProjectAssigneeId(c, recordId, acc, authorId);
    }
    const res = await c.query(
      `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [recordId, userId, role]
    );
    if ((res.rowCount ?? 0) === 0) return false;
    if (isProjectOwnerRole) {
      await logProjectOwnerChange(c, acc, recordId, actorId ?? null, before, authorId);
    }
    await logAssigneeChange(recordId, userId, role, 'added', actorId, c);
    await emit(c, {
      accountId: acc,
      aggregateType: 'record',
      aggregateId: recordId,
      type: 'record.assignee_changed',
      payload: { recordId, action: 'added', userId, role },
      actorId: actorId ?? null,
    });
    return true;
  });
  // Уведомляем назначенного, кроме случая самоназначения.
  if (inserted && userId !== actorId) {
    await notify(acc, userId, 'assigned', assignedNotice(role, rec.title), recordId);
  }
  return assigneesOf(recordId);
}

/**
 * Передача задачи с экрана загрузки. Устаревший источник нельзя трактовать
 * как добавление ещё одного исполнителя. История и уведомление входят в ту же транзакцию.
 */
export async function transferTaskAssignee(
  recordId: number, fromUserId: number | null, toUserId: number, actorId: number,
): Promise<number[]> {
  const acc = await accountId();
  await assertAssignableUsers(acc, [toUserId]);
  return tx(async (c) => {
    const task = (await c.query<{ title: string }>(
      `SELECT r.title FROM records r JOIN object_types ot ON ot.id=r.object_type_id
        WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL AND ot.key='task' FOR UPDATE OF r`,
      [recordId, acc],
    )).rows[0];
    if (!task) throw Object.assign(new Error('Задача не найдена'), { status: 404 });

    const members = (await c.query<{ userId: number; role: AssigneeRole }>(
      'SELECT user_id AS "userId", role FROM record_assignees WHERE record_id=$1 ORDER BY user_id FOR UPDATE',
      [recordId],
    )).rows;
    const ids = new Set(members.filter((m) => m.role === 'assignee').map((m) => Number(m.userId)));
    if (fromUserId != null && !ids.has(fromUserId)) {
      throw Object.assign(new Error('Исполнитель задачи уже изменился. Обновите список задач.'), { status: 409 });
    }
    await assertMayChangeTask(recordId, actorId);
    if (fromUserId != null && fromUserId !== toUserId) {
      await assertMayRemoveMembers(c, recordId, actorId, [fromUserId], 'assignee', ids.has(toUserId) ? 0 : 1);
    }
    if (!ids.has(toUserId)) {
      const currentRoles = members.filter((m) => Number(m.userId) === toUserId).map((m) => m.role);
      const plan = planRoleAssignment({ role: 'assignee', userId: toUserId, actorId, currentRoles });
      if (!plan.ok) throw Object.assign(new Error(plan.error), { status: plan.status });
      if (plan.dropAuditor) {
        await c.query(`DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'`, [recordId, toUserId]);
        await logAssigneeChange(recordId, toUserId, 'auditor', 'removed', actorId, c);
      }
      await c.query(`INSERT INTO record_assignees (record_id,user_id,role) VALUES ($1,$2,'assignee')`, [recordId, toUserId]);
      await logAssigneeChange(recordId, toUserId, 'assignee', 'added', actorId, c);
      await emit(c, {
        accountId: acc,
        aggregateType: 'record',
        aggregateId: recordId,
        type: 'record.assignee_changed',
        payload: { recordId, action: 'added', userId: toUserId, role: 'assignee' },
        actorId,
      });
      if (actorId !== toUserId) await notify(acc, toUserId, 'assigned', assignedNotice('assignee', task.title), recordId, c);
      ids.add(toUserId);
    }
    if (fromUserId != null && fromUserId !== toUserId) {
      await c.query(`DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='assignee'`, [recordId, fromUserId]);
      await logAssigneeChange(recordId, fromUserId, 'assignee', 'removed', actorId, c);
      await emit(c, {
        accountId: acc,
        aggregateType: 'record',
        aggregateId: recordId,
        type: 'record.assignee_changed',
        payload: { recordId, action: 'removed', userId: fromUserId, role: 'assignee' },
        actorId,
      });
      ids.delete(fromUserId);
    }
    return [...ids].sort((a, b) => a - b);
  });
}

/**
 * Снять исполнителя записи (по роли, если задана). Возвращает обновлённый список.
 *
 * У задачи (жучок №229) себя снимает любой, кто на ней есть, других — только
 * постановщик и администратор; последнего исполнителя задачи, которой он
 * обязателен, не снимает никто (record-rights.ts). actorId не задан —
 * внутренний вызов, правила не применяются.
 */
export async function removeAssignee(
  recordId: number, userId: number, role?: AssigneeRole, actorId?: number | null
): Promise<RecordAssignee[]> {
  return withRecordActor(actorId, () => removeAssigneeInPermissionContext(recordId, userId, role, actorId));
}

async function removeAssigneeInPermissionContext(
  recordId: number, userId: number, role?: AssigneeRole, actorId?: number | null
): Promise<RecordAssignee[]> {
  await assertMayChangeTask(recordId, actorId ?? null);
  const acc = await accountId();
  // Проверка и снятие — под блокировкой записи: два одновременных снятия двух
  // последних исполнителей иначе оба увидели бы «останется один».
  await tx(async (c) => {
    const head = (await c.query<{ typeKey: string; authorId: number | null }>(
      `SELECT ot.key AS "typeKey", r.author_id AS "authorId"
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id=$1 FOR UPDATE OF r`,
      [recordId]
    )).rows[0];
    if (actorId != null) await assertMayRemoveMembers(c, recordId, actorId, [userId], role);
    const isOwnerRole = head?.typeKey === 'project' && (role === undefined || role === 'assignee');
    const authorId = head?.authorId == null ? null : Number(head.authorId);
    const before = isOwnerRole ? await primaryProjectAssigneeId(c, recordId, acc, authorId) : null;
    const res = role
      ? await c.query<{ role: string }>('DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role=$3 RETURNING role', [recordId, userId, role])
      : await c.query<{ role: string }>('DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 RETURNING role', [recordId, userId]);
    const removedCount = res.rowCount ?? res.rows.length;
    if (removedCount > 0 && isOwnerRole && before === userId) {
      await logProjectOwnerChange(c, acc, recordId, actorId ?? null, before, authorId);
    }
    // Снимать было некого — и в ленте/outbox писать нечего.
    const removedRoles = res.rows.length > 0
      ? res.rows.map((r) => r.role)
      : (removedCount > 0 ? [role ?? 'assignee'] : []);
    for (const removedRole of removedRoles) {
      await logAssigneeChange(recordId, userId, removedRole, 'removed', actorId, c);
      await emit(c, {
        accountId: acc,
        aggregateType: 'record',
        aggregateId: recordId,
        type: 'record.assignee_changed',
        payload: { recordId, action: 'removed', userId, role: removedRole },
        actorId: actorId ?? null,
      });
    }
  });
  return assigneesOf(recordId);
}
