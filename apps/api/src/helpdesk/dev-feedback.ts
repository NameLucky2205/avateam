// Обратная связь разработки в техподдержку (GitLab #417):
//  - статус связанных задач разработки и версия исправления (fixedInVersion) для обращения;
//  - уведомление ответственных по обращению при выкладке задачи на прод или закрытии с версией;
//  - счётчик ожидающих обращений (waitingTicketCount) для экранов «Разбор», «Бэклог» и карточки задачи.

import type pg from 'pg';
import { pool, type Db } from '../db.js';
import { log } from '../logger.js';
import { accountId } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import { runWithActorPermissions } from '../permission-context.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, recordVisibleTo, type Viewer } from '../records.js';
import { readScopeForRecords } from '../dev/project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from '../dev/project-key.js';
import { safeVersionLabel } from '../dev/product-versions-rules.js';
import { httpError } from '../dev/intake-common.js';

const lg = log('helpdesk-dev-feedback');

export interface TicketLinkedDevTask {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  boardName: string | null;
  columnName: string | null;
  /** Текущий этап: 'prod' | 'preprod' | 'test' | стадия колонки | ключ статуса. */
  stage: string | null;
  /** Версия исправления (релиз продукта или тег выкладки на прод), когда задача исправлена/на проде. */
  fixedInVersion: string | null;
  /** Плановая версия релиза, пока задача ещё в работе. */
  targetVersion: string | null;
  deployedToProdAt: string | null;
}

export interface RecordDevStatusResult {
  recordId: number;
  objectTypeKey: string;
  tasks: TicketLinkedDevTask[];
  fixedInVersion: string | null;
  waitingTicketCount: number;
}

const SQL_ALIAS_RE = /^[a-z_][a-z0-9_]*$/i;
const SQL_PARAM_RE = /^\$\d+$/;

function assertSqlAlias(alias: string, name: string): string {
  if (!SQL_ALIAS_RE.test(alias)) {
    throw new Error(`Invalid SQL alias for ${name}: ${alias}`);
  }
  return alias;
}

function assertSqlParam(param: string): string {
  if (!SQL_PARAM_RE.test(param)) {
    throw new Error(`Invalid SQL parameter placeholder: ${param}`);
  }
  return param;
}

/**
 * Адаптирует единое определение RECORD_OPEN_SQL к произвольным алиасам таблиц
 * records и statuses, когда алиасы `r`/`s` заняты внешним запросом (например,
 * задачей разработки в «Разборе» или «Бэклоге»).
 */
export function recordOpenSqlFor(recordAlias: string, statusAlias: string): string {
  assertSqlAlias(recordAlias, 'recordAlias');
  assertSqlAlias(statusAlias, 'statusAlias');
  return RECORD_OPEN_SQL.replace(/\b(r|s)\./g, (_match, alias: string) =>
    `${alias === 'r' ? recordAlias : statusAlias}.`,
  );
}

/**
 * SQL-предикат: у задачи разработки (алиас taskAlias) есть хотя бы одно открытое
 * не удалённое обращение клиента (через sourceTicketId или record_links).
 * Использует единое определение RECORD_OPEN_SQL (исключает дубли и закрытые
 * импортированные обращения Planfix, GitLab #570).
 */
export function openWaitingTicketExistsSql(taskAlias = 'r', accParam = '$1'): string {
  assertSqlAlias(taskAlias, 'taskAlias');
  assertSqlParam(accParam);
  return `EXISTS (
    SELECT 1
      FROM records tk
      JOIN object_types tk_ot ON tk_ot.id = tk.object_type_id AND tk_ot.key = 'ticket'
      LEFT JOIN statuses tk_s ON tk_s.id = tk.status_id
     WHERE tk.account_id = ${accParam}
       AND tk.deleted_at IS NULL
       AND tk.delete_requested_at IS NULL
       AND ${recordOpenSqlFor('tk', 'tk_s')}
       AND (
         ${taskAlias}.data->>'sourceTicketId' = tk.id::text
         OR EXISTS (
           SELECT 1 FROM record_links tk_rl
            WHERE (tk_rl.from_id = tk.id AND tk_rl.to_id = ${taskAlias}.id)
               OR (tk_rl.to_id = tk.id AND tk_rl.from_id = ${taskAlias}.id)
         )
       )
  )`;
}

/**
 * Сколько открытых обращений клиентов ждут каждую из задач разработки (один запрос на пачку).
 * Дедуплицирует обращения, связанные одновременно через sourceTicketId и record_links.
 */
export async function waitingTicketCountsForTasks(
  acc: number,
  taskIds: readonly number[],
  db: Db = pool,
): Promise<Map<number, number>> {
  const unique = [...new Set(taskIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  const out = new Map<number, number>();
  if (!unique.length) return out;

  const { rows } = await db.query<{ taskId: string; cnt: number }>(
    `WITH pairs AS (
       SELECT r.id AS task_id, tk.id AS ticket_id
         FROM records r
         JOIN records tk ON tk.account_id = $1
          AND tk.deleted_at IS NULL
          AND tk.delete_requested_at IS NULL
          AND r.data->>'sourceTicketId' = tk.id::text
         JOIN object_types tk_ot ON tk_ot.id = tk.object_type_id AND tk_ot.key = 'ticket'
         LEFT JOIN statuses tk_s ON tk_s.id = tk.status_id
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[])
          AND ${recordOpenSqlFor('tk', 'tk_s')}
       UNION
       SELECT x.task_id, tk.id AS ticket_id
         FROM (
           SELECT rl.to_id AS task_id, rl.from_id AS ticket_id
             FROM record_links rl
            WHERE rl.to_id = ANY($2::bigint[])
           UNION ALL
           SELECT rl.from_id AS task_id, rl.to_id AS ticket_id
             FROM record_links rl
            WHERE rl.from_id = ANY($2::bigint[])
         ) x
         JOIN records task ON task.id = x.task_id AND task.account_id = $1
         JOIN records tk ON tk.id = x.ticket_id
          AND tk.account_id = $1
          AND tk.deleted_at IS NULL
          AND tk.delete_requested_at IS NULL
         JOIN object_types tk_ot ON tk_ot.id = tk.object_type_id AND tk_ot.key = 'ticket'
         LEFT JOIN statuses tk_s ON tk_s.id = tk.status_id
        WHERE ${recordOpenSqlFor('tk', 'tk_s')}
     )
     SELECT task_id AS "taskId", count(DISTINCT ticket_id)::int AS cnt
       FROM pairs
      GROUP BY task_id`,
    [acc, unique],
  );
  for (const row of rows) {
    out.set(Number(row.taskId), Number(row.cnt));
  }
  return out;
}

interface TaskVersionMeta {
  releaseVersion: string | null;
  releaseName: string | null;
  prodVersion: string | null;
  deployedToProdAt: string | null;
  latestDeployStage: string | null;
}

/** Найти версию релиза и продовой выкладки для набора задач разработки. */
async function readTaskVersionsMeta(
  db: Db,
  acc: number,
  taskIds: readonly number[],
): Promise<Map<number, TaskVersionMeta>> {
  const out = new Map<number, TaskVersionMeta>();
  if (!taskIds.length) return out;

  const [relRes, depRes] = await Promise.all([
    db.query<{
      recordId: string;
      version: string | null;
      boardName: string;
    }>(
      `WITH links AS (
         SELECT t.record_id, rel.id AS release_id, 0 AS prio
           FROM dev_release_tasks t
           JOIN dev_releases rel ON rel.id = t.release_id AND rel.account_id = $1
          WHERE t.account_id = $1 AND t.record_id = ANY($2::bigint[]) AND t.removed_at IS NULL
         UNION ALL
         SELECT l.record_id, rel.id AS release_id, 1 AS prio
           FROM record_locations l
           JOIN dev_releases rel ON rel.board_id = l.board_id AND rel.account_id = $1
          WHERE l.account_id = $1 AND l.record_id = ANY($2::bigint[])
         UNION ALL
         SELECT r.id AS record_id, rel.id AS release_id, 2 AS prio
           FROM records r
           JOIN record_locations l ON l.record_id = r.parent_id AND l.account_id = $1
           JOIN dev_releases rel ON rel.board_id = l.board_id AND rel.account_id = $1
          WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.parent_id IS NOT NULL
       )
       SELECT DISTINCT ON (links.record_id)
              links.record_id AS "recordId",
              NULLIF(btrim(COALESCE(rel.version, '')), '') AS version,
              b.name AS "boardName"
         FROM links
         JOIN dev_releases rel ON rel.id = links.release_id AND rel.account_id = $1
         JOIN boards b ON b.id = rel.board_id AND b.archived_at IS NULL
        ORDER BY links.record_id, (rel.released_at IS NOT NULL) DESC, links.prio ASC, rel.id DESC`,
      [acc, [...taskIds]],
    ),
    db.query<{
      recordId: string;
      stage: string;
      deployedAt: Date | string | null;
      ref: string | null;
      sha: string | null;
    }>(
      `SELECT d.record_id AS "recordId",
              d.stage,
              d.deployed_at AS "deployedAt",
              gd.ref,
              COALESCE(gd.sha, d.sha) AS sha
         FROM git_record_deliveries d
         LEFT JOIN git_deployments gd ON gd.id = d.deployment_id AND gd.account_id = d.account_id
        WHERE d.account_id = $1
          AND d.record_id = ANY($2::bigint[])
          AND d.deployed_at IS NOT NULL
        ORDER BY d.record_id,
                 CASE d.stage WHEN 'prod' THEN 0 WHEN 'preprod' THEN 1 WHEN 'test' THEN 2 ELSE 3 END,
                 d.deployed_at DESC`,
      [acc, [...taskIds]],
    ),
  ]);

  const ensure = (id: number): TaskVersionMeta => {
    let cur = out.get(id);
    if (!cur) {
      cur = { releaseVersion: null, releaseName: null, prodVersion: null, deployedToProdAt: null, latestDeployStage: null };
      out.set(id, cur);
    }
    return cur;
  };

  for (const r of relRes?.rows ?? []) {
    const meta = ensure(Number(r.recordId));
    meta.releaseVersion = r.version ?? null;
    meta.releaseName = r.boardName?.trim() || null;
  }

  for (const d of depRes?.rows ?? []) {
    const meta = ensure(Number(d.recordId));
    if (!meta.latestDeployStage) meta.latestDeployStage = d.stage;
    if (d.stage === 'prod' && !meta.deployedToProdAt) {
      meta.deployedToProdAt = d.deployedAt ? new Date(d.deployedAt).toISOString() : null;
      meta.prodVersion = safeVersionLabel(d.ref, d.sha);
    }
  }

  return out;
}

function cleanStringField(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed || null;
}

function pickVersionForTask(
  meta: TaskVersionMeta | undefined,
  fixedInReleaseField: string | null,
): { releaseCandidate: string | null; prodCandidate: string | null } {
  const releaseCandidate = meta?.releaseVersion ?? fixedInReleaseField ?? meta?.releaseName ?? null;
  const prodCandidate = meta?.prodVersion ?? null;
  return { releaseCandidate, prodCandidate };
}

/**
 * Статус разработки и версия исправления для обращения клиента (или счётчик ожидающих обращений для задачи).
 * Маршрут: GET /api/records/:id/dev-status.
 */
export async function getRecordDevStatus(recordId: number, viewer: Viewer): Promise<RecordDevStatusResult> {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
  if (!(await recordVisibleTo(recordId, viewer))) throw httpError(404, 'Запись не найдена');

  const acc = await accountId();
  const baseRow = (await pool.query<{
    id: string;
    typeKey: string;
    statusKey: string | null;
    closed: boolean;
    fixedInRelease: string | null;
  }>(
    `SELECT r.id, ot.key AS "typeKey", s.key AS "statusKey", NOT ${RECORD_OPEN_SQL} AS closed,
            NULLIF(btrim(COALESCE(r.data->>'fixedInRelease', '')), '') AS "fixedInRelease"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.id = $2 AND r.deleted_at IS NULL`,
    [acc, recordId],
  )).rows[0];
  if (!baseRow) throw httpError(404, 'Запись не найдена');

  if (baseRow.typeKey !== 'ticket') {
    const [counts, versions] = await Promise.all([
      waitingTicketCountsForTasks(acc, [recordId]),
      readTaskVersionsMeta(pool, acc, [recordId]),
    ]);
    const meta = versions.get(recordId);
    const { releaseCandidate, prodCandidate } = pickVersionForTask(meta, baseRow.fixedInRelease);
    const isFixed = (baseRow.closed && baseRow.statusKey !== 'cancelled') || meta?.deployedToProdAt != null;
    const fixedInVersion = isFixed ? (releaseCandidate ?? prodCandidate) : null;
    return {
      recordId,
      objectTypeKey: baseRow.typeKey,
      tasks: [],
      fixedInVersion,
      waitingTicketCount: counts.get(recordId) ?? 0,
    };
  }

  return runWithActorPermissions(viewer.userId, async () => {
    const candidateRows = (await pool.query<{ id: string }>(
      `SELECT DISTINCT r.id
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
        WHERE r.account_id = $1
          AND r.deleted_at IS NULL
          AND ${NOT_DUPLICATE_SQL}
          AND (
            r.data->>'sourceTicketId' = ($2::bigint)::text
            OR EXISTS (
              SELECT 1 FROM record_links rl
               WHERE (rl.from_id = $2::bigint AND rl.to_id = r.id)
                  OR (rl.to_id = $2::bigint AND rl.from_id = r.id)
            )
          )
          AND (
            COALESCE((r.data->>'_dev')::boolean, false) = true
            OR r.data->>'sourceTicketId' = ($2::bigint)::text
            OR EXISTS (SELECT 1 FROM dev_intake_state dis WHERE dis.account_id = $1 AND dis.record_id = r.id)
            OR EXISTS (SELECT 1 FROM record_locations loc WHERE loc.account_id = $1 AND loc.record_id = r.id)
            OR EXISTS (SELECT 1 FROM dev_release_tasks drt WHERE drt.account_id = $1 AND drt.record_id = r.id AND drt.removed_at IS NULL)
          )
        ORDER BY r.id DESC
        LIMIT 50`,
      [acc, recordId],
    )).rows;

    const candidateIds = candidateRows.map((r) => Number(r.id));
    if (!candidateIds.length) {
      return {
        recordId,
        objectTypeKey: 'ticket',
        tasks: [],
        fixedInVersion: null,
        waitingTicketCount: 0,
      };
    }

    const params: unknown[] = [acc, candidateIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, candidateIds));
    const { rows } = await pool.query<{
      id: string;
      title: string;
      statusKey: string | null;
      statusName: string | null;
      closed: boolean;
      fixedInRelease: string | null;
      boardName: string | null;
      columnName: string | null;
      columnStage: string | null;
    }>(
      `SELECT r.id, r.title,
              s.key AS "statusKey", s.name AS "statusName", NOT ${RECORD_OPEN_SQL} AS closed,
              NULLIF(btrim(COALESCE(r.data->>'fixedInRelease', '')), '') AS "fixedInRelease",
              place.board_name AS "boardName",
              place.column_name AS "columnName",
              place.column_stage AS "columnStage"
         FROM unnest($2::bigint[]) AS want(id)
        CROSS JOIN LATERAL (SELECT * FROM records WHERE id = want.id AND account_id = $1 AND deleted_at IS NULL OFFSET 0) r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
         LEFT JOIN LATERAL (
           SELECT b.name AS board_name, bc.name AS column_name, bc.stage AS column_stage
             FROM record_locations l
             JOIN boards b ON b.id = l.board_id AND b.archived_at IS NULL
             LEFT JOIN board_columns bc ON bc.id = l.column_id
            WHERE l.account_id = $1 AND l.record_id = r.id
            ORDER BY l.is_primary DESC, (b.closed_at IS NULL) DESC, l.id ASC
            LIMIT 1
         ) place ON TRUE
        WHERE TRUE ${scope}
        ORDER BY r.id DESC`,
      params,
    );

    if (!rows.length) {
      return {
        recordId,
        objectTypeKey: 'ticket',
        tasks: [],
        fixedInVersion: null,
        waitingTicketCount: 0,
      };
    }

    const visibleIds = rows.map((r) => Number(r.id));
    const [keys, versions] = await Promise.all([
      projectKeysOfRecords(visibleIds, acc),
      readTaskVersionsMeta(pool, acc, visibleIds),
    ]);
    const keyOf = taskKeyFormatter(keys);

    const tasks: TicketLinkedDevTask[] = rows.map((row) => {
      const id = Number(row.id);
      const meta = versions.get(id);
      const { releaseCandidate, prodCandidate } = pickVersionForTask(meta, row.fixedInRelease);
      const isFixed = (row.closed && row.statusKey !== 'cancelled') || meta?.deployedToProdAt != null;
      const fixedInVersion = isFixed ? (releaseCandidate ?? prodCandidate) : null;
      const targetVersion = !isFixed ? releaseCandidate : null;
      const stage = meta?.deployedToProdAt
        ? 'prod'
        : meta?.latestDeployStage ?? row.columnStage ?? row.statusKey ?? null;
      return {
        id,
        key: keyOf(id),
        title: row.title,
        statusKey: row.statusKey ?? null,
        statusName: row.statusName ?? null,
        closed: row.closed === true,
        boardName: row.boardName ?? null,
        columnName: row.columnName ?? null,
        stage,
        fixedInVersion,
        targetVersion,
        deployedToProdAt: meta?.deployedToProdAt ?? null,
      };
    });

    const summaryVersion = tasks.find((t) => t.deployedToProdAt && t.fixedInVersion)?.fixedInVersion
      ?? tasks.find((t) => t.fixedInVersion)?.fixedInVersion
      ?? null;

    return {
      recordId,
      objectTypeKey: 'ticket',
      tasks,
      fixedInVersion: summaryVersion,
      waitingTicketCount: 0,
    };
  });
}

export interface NotifyTicketsOnDevFixOptions {
  accountId: number;
  taskId: number;
  taskTitle?: string | null;
  version: string | null;
  trigger: 'prod_deploy' | 'task_done';
  actorId?: number | null;
  client?: pg.PoolClient;
}

interface LinkedTicketNotifyRow {
  id: string;
  title: string | null;
  authorId: string | null;
  takenBy: string | null;
  assigneeIds: Array<string | number> | null;
}

/**
 * Уведомить ответственных по связанным открытым обращениям, когда задача разработки
 * доехала до прода или закрылась с известной версией релиза (#417).
 * Идемпотентна по (ticketId, taskId, version) и не роняет родительскую транзакцию.
 */
export async function notifyTicketsOnDevFix(opts: NotifyTicketsOnDevFixOptions): Promise<number> {
  const db: Db = opts.client ?? pool;
  const useSavepoint = opts.client != null && typeof (opts.client as { release?: unknown }).release === 'function';
  if (useSavepoint) {
    await db.query('SAVEPOINT sp_dev_ticket_fix_notify');
  }

  try {
    const cleanVersion = cleanStringField(opts.version);
    const taskRow = opts.taskTitle?.trim()
      ? { title: opts.taskTitle.trim() }
      : (await db.query<{ title: string | null }>(
          'SELECT title FROM records WHERE account_id = $1 AND id = $2 AND deleted_at IS NULL',
          [opts.accountId, opts.taskId],
        )).rows[0];
    if (!taskRow) {
      if (useSavepoint) await db.query('RELEASE SAVEPOINT sp_dev_ticket_fix_notify');
      return 0;
    }
    const taskTitle = (taskRow.title ?? '').trim() || `#${opts.taskId}`;

    const { rows: tickets } = await db.query<LinkedTicketNotifyRow>(
      `WITH linked AS (
         SELECT tk.id
           FROM records src
           JOIN records tk ON tk.account_id = $1
            AND tk.deleted_at IS NULL
            AND tk.delete_requested_at IS NULL
            AND src.data->>'sourceTicketId' = tk.id::text
          WHERE src.account_id = $1 AND src.id = $2
         UNION
         SELECT rl.from_id AS id FROM record_links rl WHERE rl.to_id = $2
         UNION
         SELECT rl.to_id AS id FROM record_links rl WHERE rl.from_id = $2
       )
       SELECT tk.id, tk.title, tk.author_id AS "authorId", tk.taken_by AS "takenBy",
              ARRAY(
                SELECT ra.user_id
                  FROM record_assignees ra
                 WHERE ra.record_id = tk.id AND ra.role IN ('assignee', 'responsible')
                 ORDER BY ra.assigned_seq, ra.user_id
              ) AS "assigneeIds"
         FROM linked
         JOIN records tk ON tk.id = linked.id
          AND tk.account_id = $1
          AND tk.deleted_at IS NULL
          AND tk.delete_requested_at IS NULL
         JOIN object_types ot ON ot.id = tk.object_type_id AND ot.key = 'ticket'
         LEFT JOIN statuses s ON s.id = tk.status_id
        WHERE ${recordOpenSqlFor('tk', 's')}
        ORDER BY tk.id`,
      [opts.accountId, opts.taskId],
    );

    if (!tickets.length) {
      if (useSavepoint) await db.query('RELEASE SAVEPOINT sp_dev_ticket_fix_notify');
      return 0;
    }

    let notifiedCount = 0;
    const versionKey = cleanVersion ?? '';
    for (const tk of tickets) {
      const ticketId = Number(tk.id);
      const already = await db.query(
        `SELECT 1 FROM record_actions
          WHERE record_id = $1
            AND type = 'system'
            AND payload->>'kind' = 'dev_fix_notified'
            AND payload->>'taskId' = $2::text
            AND COALESCE(payload->>'version', '') = $3
          LIMIT 1`,
        [ticketId, String(opts.taskId), versionKey],
      );
      if ((already.rowCount ?? 0) > 0) continue;

      const rawRecipients: number[] = [];
      for (const id of tk.assigneeIds ?? []) {
        const uid = Number(id);
        if (Number.isSafeInteger(uid) && uid > 0) rawRecipients.push(uid);
      }
      if (tk.takenBy != null) {
        const uid = Number(tk.takenBy);
        if (Number.isSafeInteger(uid) && uid > 0) rawRecipients.push(uid);
      }
      if (!rawRecipients.length && tk.authorId != null) {
        const uid = Number(tk.authorId);
        if (Number.isSafeInteger(uid) && uid > 0) rawRecipients.push(uid);
      }

      const deduped = [...new Set(rawRecipients)].filter((uid) => opts.actorId == null || uid !== opts.actorId);
      const text = cleanVersion
        ? `Задача разработки «${taskTitle}» исправлена в версии ${cleanVersion} — можно ответить клиенту`
        : `Задача разработки «${taskTitle}» выложена на прод — можно ответить клиенту`;

      if (deduped.length > 0) {
        await notifyMany(opts.accountId, deduped, 'dev_fix_released', text, ticketId, opts.client);
      }

      await db.query(
        `INSERT INTO record_actions (record_id, author_id, type, is_hidden, text, payload)
         VALUES ($1, $2, 'system', true, $3, $4::jsonb)`,
        [
          ticketId,
          opts.actorId ?? null,
          text,
          JSON.stringify({
            kind: 'dev_fix_notified',
            taskId: opts.taskId,
            version: cleanVersion,
            trigger: opts.trigger,
          }),
        ],
      );
      notifiedCount += 1;
    }

    if (useSavepoint) await db.query('RELEASE SAVEPOINT sp_dev_ticket_fix_notify');
    return notifiedCount;
  } catch (err) {
    if (useSavepoint) {
      await db.query('ROLLBACK TO SAVEPOINT sp_dev_ticket_fix_notify');
      await db.query('RELEASE SAVEPOINT sp_dev_ticket_fix_notify');
    }
    lg.warn({ err, taskId: opts.taskId, trigger: opts.trigger }, 'не удалось уведомить обращения об исправлении задачи');
    return 0;
  }
}

/**
 * Хук при закрытии задачи разработки (`setStatus` → неактивный не-cancelled статус):
 * если у задачи известна версия релиза или продовой выкладки, уведомляем связанные обращения (#417).
 */
export async function notifyTicketsOnDevTaskDone(
  c: pg.PoolClient,
  acc: number,
  task: { id: number; title: string; data: Record<string, unknown>; actorId: number | null },
): Promise<number> {
  try {
    const fixedInReleaseField = cleanStringField(task.data.fixedInRelease);
    const versions = await readTaskVersionsMeta(c, acc, [task.id]);
    const meta = versions.get(task.id);
    const { releaseCandidate, prodCandidate } = pickVersionForTask(meta, fixedInReleaseField);
    const version = releaseCandidate ?? prodCandidate;
    if (!version) return 0;

    return await notifyTicketsOnDevFix({
      accountId: acc,
      taskId: task.id,
      taskTitle: task.title,
      version,
      trigger: 'task_done',
      actorId: task.actorId,
      client: c,
    });
  } catch (err) {
    lg.warn({ err, taskId: task.id }, 'не удалось проверить уведомления обращений при закрытии задачи');
    return 0;
  }
}

/**
 * Хук при выкладке на прод: для каждой задачи из выкладки определяем версию
 * (версия релиза продукта приоритетнее тега/ref выкладки) и уведомляем связанные обращения.
 */
export async function notifyTicketsOnProdDeployment(
  acc: number,
  recordIds: readonly number[],
  deployRef: string | null | undefined,
  deploySha: string | null | undefined,
  actorId: number | null = null,
): Promise<number> {
  if (!recordIds.length) return 0;
  const fallbackVersion = safeVersionLabel(deployRef, deploySha);
  const versions = await readTaskVersionsMeta(pool, acc, recordIds);
  let total = 0;
  for (const taskId of recordIds) {
    const meta = versions.get(taskId);
    const version = meta?.releaseVersion ?? meta?.prodVersion ?? fallbackVersion ?? meta?.releaseName ?? null;
    total += await notifyTicketsOnDevFix({
      accountId: acc,
      taskId,
      version,
      trigger: 'prod_deploy',
      actorId,
    });
  }
  return total;
}
