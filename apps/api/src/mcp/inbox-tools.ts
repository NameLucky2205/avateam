// MCP-инструменты разбора входящих (inbox triage): список неразобранных записей и решение по разбору (Milestone #25, #321).
//
// list_inbox показывает открытые записи, у которых не хватает хотя бы одного
// атрибута разбора (приоритет, модуль или исполнитель) — строго в рамках
// прав видимости вызывающего (recordReadScopeSql + RLS).
//
// triage_record принимает решение (accept / reject / duplicate) с ОБЯЗАТЕЛЬНОЙ
// причиной (reason), всегда оставляет комментарий от имени агента в ленте
// записи и выполняет соответствующее действие (поля/исполнитель/доска/связь/статус).

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { assertAssignableUsers } from '../assignee-validation.js';
import { assertBoardAccess, assertColumnAccess, moveRecord } from '../dev/boards.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { addLink, type LinkKind } from '../links.js';
import { can, fieldRuleCache } from '../permissions.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { recordVisibleTo } from '../records/scope.js';
import {
  addAssignee,
  addComment,
  assertMayChangeTask,
  getRecord,
  isRecordAuditor,
  recordReadScopeSql,
  updateRecordWithoutResult,
  type Viewer,
} from '../records.js';
import { setStatusClosingChildren } from '../records-open-children.js';
import { closesRecord, OPEN_CHILDREN_CODE, openChildrenMessage, type OpenChild } from '../open-children-rules.js';
import { effectiveCompletionPolicy, loadCompletionPolicies, openChecklistCount } from '../task-completion-policy.js';
import { primaryBoardCascadeRules } from '../record-cascade.js';
import {
  asObject,
  FORBIDDEN,
  InvalidToolArgs,
  NOT_FOUND,
  optionalBoolean,
  optionalId,
  optionalLimit,
  optionalString,
  requireId,
  requireString,
  type McpTool,
} from './args.js';
import { assertLinkEndpointEditable } from './link-tools.js';
import { t } from '@avateam/shared';

export const TRIAGE_ACTIONS = ['accept', 'reject', 'duplicate'] as const;
export type TriageAction = (typeof TRIAGE_ACTIONS)[number];

const DEFAULT_INBOX_LIMIT = 50;
const MAX_INBOX_LIMIT = 200;
const MAX_REASON_LEN = 4000;
const MAX_MODULE_LEN = 120;

const PRIORITY_SCALE_MAP: Readonly<Record<string, { priority: 1 | 2 | 3; severity: 'P0' | 'P1' | 'P2' | 'P3' }>> = {
  P0: { priority: 1, severity: 'P0' },
  P1: { priority: 1, severity: 'P1' },
  P2: { priority: 2, severity: 'P2' },
  P3: { priority: 3, severity: 'P3' },
};

/** Разобрать приоритет разбора: 1–3 или P0–P3 (P0/P1 → 1, P2 → 2, P3 → 3). */
export function parseTriagePriority(raw: unknown): { priority: 1 | 2 | 3; severity?: 'P0' | 'P1' | 'P2' | 'P3' } | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') {
    if (raw === 1 || raw === 2 || raw === 3) return { priority: raw };
    throw new InvalidToolArgs('Поле "priority" должно быть 1, 2, 3 или строкой P0–P3');
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toUpperCase();
    if (trimmed in PRIORITY_SCALE_MAP) return PRIORITY_SCALE_MAP[trimmed];
    if (trimmed === '1' || trimmed === '2' || trimmed === '3') {
      return { priority: Number(trimmed) as 1 | 2 | 3 };
    }
  }
  throw new InvalidToolArgs('Поле "priority" должно быть 1, 2, 3 или строкой P0–P3');
}

interface InboxRow {
  id: number | string;
  seq: number | null;
  title: string;
  objectTypeKey: string;
  statusKey: string | null;
  statusName: string | null;
  projectId: number | string | null;
  projectName: string | null;
  priority: string | null;
  module: string | null;
  assigneeCount: number | string;
  createdAt: string;
}

/** Найти подходящую колонку доски (приоритетно backlog, иначе первая по порядку). */
async function resolveBoardColumn(
  boardId: number | undefined,
  columnId: number | undefined,
  viewer: Viewer,
): Promise<number | undefined> {
  if (columnId !== undefined) {
    const colBoardId = await assertColumnAccess(columnId, viewer);
    if (boardId !== undefined && Number(colBoardId) !== boardId) {
      throw new InvalidToolArgs('Указанная колонка не принадлежит указанной доске');
    }
    return columnId;
  }
  if (boardId === undefined) return undefined;

  await assertBoardAccess(boardId, viewer);
  const col = (await pool.query<{ id: number }>(
    `SELECT id FROM board_columns
      WHERE board_id = $1
      ORDER BY (CASE WHEN stage = 'backlog' THEN 0 ELSE 1 END), position, id
      LIMIT 1`,
    [boardId]
  )).rows[0];
  if (!col) throw NOT_FOUND('Колонка доски');
  return Number(col.id);
}

/** Ранг в конце колонки доски (как в planning.ts). */
async function bottomRankFor(columnId: number): Promise<number> {
  const row = (await pool.query<{ maxRank: number }>(
    'SELECT COALESCE(MAX(sort_rank), 0) AS "maxRank" FROM record_locations WHERE column_id = $1',
    [columnId]
  )).rows[0];
  return Number(row?.maxRank ?? 0) + 1;
}

const conflictError = (message: string, code?: string): Error =>
  Object.assign(new Error(message), { status: 409, ...(code ? { code } : {}) });

/**
 * Проверить field-level права на редактирование полей до любых мутаций статуса/связей,
 * чтобы запрещённое правило поля отклонялось до записи.
 */
async function assertTriageFieldsEditable(
  objectTypeId: unknown,
  viewer: Viewer,
  fieldKeys: readonly string[],
): Promise<void> {
  if (viewer.role !== 'member' || fieldKeys.length === 0) return;
  const otId = Number(objectTypeId);
  if (!Number.isSafeInteger(otId) || otId <= 0) return;
  const rules = await fieldRuleCache(viewer.role)(otId);
  for (const key of fieldKeys) {
    const rule = rules.get(key);
    if (rule && !rule.canEdit) {
      throw FORBIDDEN(t('Недостаточно прав: редактирование поля «{v0}» запрещено', { v0: key }));
    }
  }
}

/**
 * Проверить инварианты связи duplicate до смены статуса (только чтение):
 * цели, второй оригинал, цикл и цепочка «дубль дубля» отклоняются до любых записей (#636).
 * Ссылки на удалённые записи и чужие аккаунты исключаются; сторонние id включаются в текст
 * ошибки только если они видимы viewer через recordVisibleTo.
 */
async function assertDuplicateLinkAllowed(fromId: number, toId: number, viewer: Viewer): Promise<void> {
  const acc = await accountId();
  const { rows } = await pool.query<{ kind: string; a: number | string; b: number | string | null }>(
    `SELECT 'goal'::text AS kind, r.id AS a, NULL::bigint AS b
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.account_id = $1
        AND r.deleted_at IS NULL
        AND r.id = ANY($2::bigint[])
        AND ot.key = 'goal'
     UNION ALL
     SELECT 'dup'::text AS kind, l.from_id AS a, l.to_id AS b
       FROM record_links l
       JOIN records rf ON rf.id = l.from_id AND rf.account_id = $1 AND rf.deleted_at IS NULL
       JOIN records rt ON rt.id = l.to_id AND rt.account_id = $1 AND rt.deleted_at IS NULL
      WHERE l.kind = 'duplicate'
        AND (l.from_id = $3 OR l.from_id = $4 OR l.to_id = $3)
      ORDER BY 1, 2`,
    [acc, [fromId, toId], fromId, toId],
  );
  if (rows.some((r) => r.kind === 'goal')) {
    throw Object.assign(new Error(t('Квартальные цели нельзя пометить дублями')), { status: 400 });
  }
  const dupRows = rows.filter((r) => r.kind === 'dup');
  const existingRow = dupRows.find((r) => Number(r.a) === fromId);
  const existingOriginal = existingRow?.b != null ? Number(existingRow.b) : null;
  if (existingOriginal != null) {
    if (existingOriginal === toId) return;
    const message = (await recordVisibleTo(existingOriginal, viewer))
      ? t('Запись #{v0} уже отмечена как дубль записи #{v1}. У дубля может быть только один оригинал.', { v0: fromId, v1: existingOriginal })
      : t('Запись #{v0} уже отмечена как дубль другой записи. У дубля может быть только один оригинал.', { v0: fromId });
    throw Object.assign(new Error(message), { status: 400 });
  }
  const targetRow = dupRows.find((r) => Number(r.a) === toId);
  const originalOfTarget = targetRow?.b != null ? Number(targetRow.b) : null;
  if (originalOfTarget != null) {
    if (originalOfTarget === fromId) {
      throw Object.assign(
        new Error(t('Нельзя создать цикл дублей: запись #{v0} уже отмечена как дубль записи #{v1}.', { v0: toId, v1: fromId })),
        { status: 400 },
      );
    }
    const message = (await recordVisibleTo(originalOfTarget, viewer))
      ? t('Нельзя указать дубль как оригинал: запись #{v0} сама является дублем записи #{v1}. Свяжите с оригиналом #{v1}.', { v0: toId, v1: originalOfTarget })
      : t('Нельзя указать дубль как оригинал: запись #{v0} сама является дублем другой записи.', { v0: toId });
    throw Object.assign(new Error(message), { status: 400 });
  }
  const incomingRow = dupRows.find((r) => Number(r.b) === fromId);
  const incomingDuplicate = incomingRow?.a != null ? Number(incomingRow.a) : null;
  if (incomingDuplicate != null) {
    if (incomingDuplicate === toId) {
      throw Object.assign(
        new Error(t('Нельзя создать цикл дублей: запись #{v0} уже отмечена как дубль записи #{v1}.', { v0: toId, v1: fromId })),
        { status: 400 },
      );
    }
    const message = (await recordVisibleTo(incomingDuplicate, viewer))
      ? t('Запись #{v0} уже является оригиналом для дубля #{v1}. Сначала перепривяжите её дубли к #{v2}.', { v0: fromId, v1: incomingDuplicate, v2: toId })
      : t('Запись #{v0} уже является оригиналом для другого дубля. Сначала перепривяжите её дубли к #{v1}.', { v0: fromId, v1: toId });
    throw Object.assign(new Error(message), { status: 400 });
  }
}

/**
 * Проверить возможность отмены задачи без изменений (для dry_run=true в triage_record, #636):
 * учитывает политику завершения (чек-лист, подзадачи), правило доски auto_close_children и права на подзадачи.
 */
async function assertCanCancelForTriage(recordId: number, viewer: Viewer): Promise<void> {
  const head = (await pool.query(
    `SELECT ot.key AS "typeKey", cur.active AS "currentActive", r.account_id AS "accountId",
            r.project_id AS "projectId", r.data,
            (SELECT s.active FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = $2) AS "targetActive"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses cur ON cur.id = r.status_id
      WHERE r.id = $1`,
    [recordId, 'cancelled'],
  )).rows[0] as {
    typeKey: string;
    currentActive: boolean | null;
    targetActive: boolean | null;
    accountId: number | string;
    projectId: number | string | null;
    data: unknown;
  } | undefined;
  if (!head || head.typeKey !== 'task' || !closesRecord(head.currentActive, head.targetActive)) return;

  const policy = effectiveCompletionPolicy(
    await loadCompletionPolicies(pool, Number(head.accountId)),
    head.typeKey,
    head.projectId == null ? null : Number(head.projectId),
  );
  const unchecked = openChecklistCount(head.data);
  if (unchecked && policy.checklist === 'block') {
    throw conflictError(
      t('Осталось пунктов чек-листа: {v0}. Завершите их перед закрытием задачи', { v0: unchecked }),
      'open_checklist',
    );
  }

  const params: unknown[] = [recordId];
  const visibleSql = `(TRUE ${recordReadScopeSql(viewer, params)})`;
  const openRows = (await pool.query(
    `SELECT r.id, r.title, ot.key AS "typeKey", ot.status_set_id AS "statusSetId", ${visibleSql} AS visible
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.parent_id = $1 AND r.deleted_at IS NULL AND s.active IS DISTINCT FROM false
      ORDER BY r.id`,
    params,
  )).rows as OpenChild[];
  const open = openRows.map((r) => ({
    ...r,
    id: Number(r.id),
    statusSetId: Number(r.statusSetId),
    visible: r.visible === true,
  }));
  if (!open.length || policy.children === 'allow') return;
  if (policy.children === 'block') {
    throw conflictError(
      t('Правило типа или проекта запрещает закрывать задачу с открытыми подзадачами. Сначала завершите подзадачи'),
      'blocked_children',
    );
  }
  const boardRules = await primaryBoardCascadeRules(pool, recordId);
  if (!boardRules.autoCloseChildren) {
    throw conflictError(openChildrenMessage(open), OPEN_CHILDREN_CODE);
  }
  for (const child of open) {
    if (!child.visible) {
      throw conflictError(
        t('Среди подзадач есть недоступная вам — закрыть задачу вместе с ней может её постановщик или администратор'),
      );
    }
    const name = `«${child.title?.trim() || `#${child.id}`}»`;
    try {
      if (!(await can(child.typeKey, viewer.role, 'edit'))) {
        throw Object.assign(new Error(t('редактирование записей этого типа запрещено')), { status: 403 });
      }
      await assertMayChangeTask(child.id, viewer.userId);
      await assertMayHandleTicket(child.id, { userId: viewer.userId, role: viewer.role });
    } catch (e) {
      const reason = e instanceof Error ? e.message : t('нет прав');
      throw Object.assign(new Error(t('Подзадачу {v0} вам не закрыть: {v1}', { v0: name, v1: reason })), { status: 403 });
    }
  }
}

export const inboxTools: McpTool[] = [
  {
    name: 'list_inbox',
    description:
      'Список неразобранных открытых записей (входящих), у которых не заполнено хотя бы одно из полей: '
      + 'приоритет (data.priority), модуль (data.module) или исполнитель. '
      + 'Строго соблюдает права видимости вызывающего (RBAC и RLS).',
    inputSchema: {
      type: 'object',
      properties: {
        objectTypeKey: { type: 'string', description: 'Ключ типа объекта (по умолчанию task)' },
        projectId: { type: 'integer', minimum: 1, description: 'Ограничить входящие указанным проектом' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_INBOX_LIMIT, description: `Максимум записей (по умолчанию ${DEFAULT_INBOX_LIMIT})` },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const objectTypeKey = (optionalString(obj, 'objectTypeKey') ?? 'task').trim();
      if (!objectTypeKey) {
        throw new InvalidToolArgs('Поле "objectTypeKey" должно быть непустой строкой');
      }
      const projectId = optionalId(obj, 'projectId');
      const limit = optionalLimit(obj, 'limit', DEFAULT_INBOX_LIMIT, MAX_INBOX_LIMIT);

      const acc = await accountId();
      const params: unknown[] = [acc, objectTypeKey, limit];
      const scope = recordReadScopeSql(viewer, params);
      const projectFilter = projectId !== undefined ? `AND r.project_id = $${params.push(projectId)}` : '';

      const { rows } = await pool.query<InboxRow>(
        `SELECT r.id, r.seq, r.title, ot.key AS "objectTypeKey",
                s.key AS "statusKey", s.name AS "statusName",
                r.project_id AS "projectId", proj.title AS "projectName",
                NULLIF(btrim(COALESCE(r.data->>'priority', '')), '') AS priority,
                NULLIF(btrim(COALESCE(r.data->>'module', '')), '') AS module,
                (SELECT COUNT(*)::int FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee') AS "assigneeCount",
                r.created_at AS "createdAt"
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id
           LEFT JOIN statuses s ON s.id = r.status_id
           LEFT JOIN records proj ON proj.id = r.project_id
          WHERE r.account_id = $1
            AND ot.key = $2
            AND r.deleted_at IS NULL
            AND r.delete_requested_at IS NULL
            AND ${RECORD_OPEN_SQL}
            ${projectFilter}
            ${scope}
            AND (
              NULLIF(btrim(COALESCE(r.data->>'priority', '')), '') IS NULL
              OR NULLIF(btrim(COALESCE(r.data->>'module', '')), '') IS NULL
              OR NOT EXISTS (
                SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee'
              )
            )
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT $3`,
        params
      );

      const items = rows.map((r) => {
        const assigneeCount = Number(r.assigneeCount ?? 0);
        const missingFields: Array<'priority' | 'module' | 'assignee'> = [];
        if (!r.priority) missingFields.push('priority');
        if (!r.module) missingFields.push('module');
        if (assigneeCount === 0) missingFields.push('assignee');
        return {
          id: Number(r.id),
          seq: r.seq ?? null,
          title: r.title,
          objectTypeKey: r.objectTypeKey,
          statusKey: r.statusKey,
          statusName: r.statusName,
          projectId: r.projectId == null ? null : Number(r.projectId),
          projectName: r.projectName ?? null,
          priority: r.priority,
          module: r.module,
          assigneeCount,
          missingFields,
          createdAt: r.createdAt,
        };
      });

      return { objectTypeKey, items, count: items.length };
    },
  },
  {
    name: 'triage_record',
    description:
      'Разобрать входящую запись: accept (принять в работу/бэклог с опциональными приоритетом, модулем, исполнителем и доской), '
      + 'reject (отклонить и отменить) или duplicate (связать с duplicateOfId и отменить). '
      + 'Поле reason обязательно: каждый разбор публикует комментарий от имени агента с решением и обоснованием.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id разбираемой записи' },
        action: { type: 'string', enum: [...TRIAGE_ACTIONS], description: 'Решение: accept | reject | duplicate' },
        reason: { type: 'string', minLength: 1, maxLength: MAX_REASON_LEN, description: 'Обязательное обоснование решения (попадёт в комментарий)' },
        boardId: { type: 'integer', minimum: 1, description: 'Доска для размещения при accept (если не задан columnId — попадёт в Бэклог)' },
        columnId: { type: 'integer', minimum: 1, description: 'Колонка доски для размещения при accept' },
        priority: {
          oneOf: [
            { type: 'integer', enum: [1, 2, 3] },
            { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
          ],
          description: 'Приоритет (1–3 или P0–P3) при accept',
        },
        module: { type: 'string', minLength: 1, maxLength: MAX_MODULE_LEN, description: 'Модуль/компонент (data.module) при accept' },
        assigneeId: { type: 'integer', minimum: 1, description: 'Исполнитель (id пользователя) при accept' },
        duplicateOfId: { type: 'integer', minimum: 1, description: 'id основной записи (обязательно при action=duplicate)' },
        dry_run: { type: 'boolean', description: 'true — проверить права и показать запланированное действие без изменений (по умолчанию false)' },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Ключ повтора (TTL 24ч): повтор с тем же ключом и аргументами вернёт прежний ответ без дубля',
        },
      },
      required: ['recordId', 'action', 'reason'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const actionRaw = requireString(obj, 'action');
      if (!(TRIAGE_ACTIONS as readonly string[]).includes(actionRaw)) {
        throw new InvalidToolArgs(t('Поле "action" — одно из: {v0}', { v0: TRIAGE_ACTIONS.join(', ') }));
      }
      const action = actionRaw as TriageAction;

      const reason = requireString(obj, 'reason');
      if (reason.length > MAX_REASON_LEN) {
        throw new InvalidToolArgs(t('Поле "reason" длиннее {v0} символов', { v0: MAX_REASON_LEN }));
      }

      const boardId = optionalId(obj, 'boardId');
      const columnId = optionalId(obj, 'columnId');
      const parsedPriority = parseTriagePriority(obj.priority);
      const moduleRaw = optionalString(obj, 'module');
      const moduleName = moduleRaw !== undefined ? moduleRaw.trim() : undefined;
      if (moduleRaw !== undefined && !moduleName) {
        throw new InvalidToolArgs('Поле "module" не может быть пустой строкой');
      }
      if (moduleName !== undefined && moduleName.length > MAX_MODULE_LEN) {
        throw new InvalidToolArgs(t('Поле "module" длиннее {v0} символов', { v0: MAX_MODULE_LEN }));
      }
      const assigneeId = optionalId(obj, 'assigneeId');
      const duplicateOfId = optionalId(obj, 'duplicateOfId');
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;

      if (action === 'duplicate') {
        if (duplicateOfId === undefined) {
          throw new InvalidToolArgs('При action="duplicate" обязательно укажите duplicateOfId');
        }
        if (duplicateOfId === recordId) {
          throw new InvalidToolArgs('Запись не может быть дубликатом самой себя');
        }
      }

      if (viewer.isStaff === false) {
        throw FORBIDDEN(t('Доступно сотрудникам'));
      }

      // Проверка доступа на чтение и правку разбираемой записи.
      const record = await getRecord(recordId, viewer);
      if (!record) throw NOT_FOUND('Запись');
      if (!(await can(record.objectTypeKey, viewer.role, 'edit'))) {
        throw FORBIDDEN('Недостаточно прав: редактирование записей этого типа запрещено');
      }
      if (await isRecordAuditor(recordId, viewer.userId)) {
        throw FORBIDDEN('Роль «наблюдатель» на этой записи — доступно только чтение');
      }
      await assertMayChangeTask(recordId, viewer.userId);
      if (record.objectTypeKey === 'ticket') {
        await assertMayHandleTicket(recordId, { userId: viewer.userId, role: viewer.role });
      }
      if (record.rights && record.rights.comment === false) {
        throw FORBIDDEN(t('Комментирование записи запрещено'));
      }

      if (action === 'accept') {
        const placeOnBoard = columnId !== undefined || boardId !== undefined;
        const acceptFieldKeys: string[] = [];
        if (parsedPriority !== undefined) {
          acceptFieldKeys.push('priority');
          if (parsedPriority.severity) acceptFieldKeys.push('severity');
        }
        if (moduleName !== undefined) {
          acceptFieldKeys.push('module');
        }
        await assertTriageFieldsEditable(record.objectTypeId, viewer, acceptFieldKeys);
        if (assigneeId !== undefined) {
          await assertAssignableUsers(await accountId(), [assigneeId]);
        }
        const targetColId = placeOnBoard ? await resolveBoardColumn(boardId, columnId, viewer) : undefined;
        if (dryRun) {
          return {
            dryRun: true,
            recordId,
            action,
            reason,
            ...(parsedPriority ? { priority: parsedPriority.priority, ...(parsedPriority.severity ? { severity: parsedPriority.severity } : {}) } : {}),
            ...(moduleName !== undefined ? { module: moduleName } : {}),
            ...(assigneeId !== undefined ? { assigneeId } : {}),
            ...(targetColId !== undefined ? { columnId: targetColId } : {}),
            hint: 'Ничего не изменено. Для разбора повторите triage_record с dry_run=false.',
          };
        }
        const appliedDetails: string[] = [];
        const dataPatch: Record<string, unknown> = {};
        if (parsedPriority !== undefined) {
          dataPatch.priority = parsedPriority.priority;
          if (parsedPriority.severity) dataPatch.severity = parsedPriority.severity;
          appliedDetails.push(`приоритет: ${parsedPriority.severity ?? parsedPriority.priority}`);
        }
        if (moduleName !== undefined) {
          dataPatch.module = moduleName;
          appliedDetails.push(`модуль: ${moduleName}`);
        }
        if (Object.keys(dataPatch).length > 0) {
          await updateRecordWithoutResult(recordId, { data: dataPatch }, viewer.userId);
        }

        if (assigneeId !== undefined) {
          await addAssignee(recordId, assigneeId, 'assignee', viewer.userId);
          appliedDetails.push(`исполнитель: #${assigneeId}`);
        }

        let placedColumnId: number | null = null;
        if (targetColId !== undefined) {
          const rank = await bottomRankFor(targetColId);
          await moveRecord(recordId, targetColId, viewer.userId, rank, undefined, viewer);
          placedColumnId = targetColId;
          appliedDetails.push(`колонка доски: #${targetColId}`);
        }

        const suffix = appliedDetails.length ? ` (${appliedDetails.join(', ')})` : '';
        await addComment(recordId, `Разбор (принято)${suffix}: ${reason}`, viewer.userId, { viewer });

        return {
          ok: true,
          recordId,
          action,
          reason,
          commentPosted: true,
          ...(parsedPriority ? { priority: parsedPriority.priority, ...(parsedPriority.severity ? { severity: parsedPriority.severity } : {}) } : {}),
          ...(moduleName !== undefined ? { module: moduleName } : {}),
          ...(assigneeId !== undefined ? { assigneeId } : {}),
          ...(placedColumnId !== null ? { columnId: placedColumnId } : {}),
        };
      }

      if (action === 'reject') {
        await assertTriageFieldsEditable(record.objectTypeId, viewer, ['resolution']);
        const willCancel = record.statusKey !== 'cancelled';
        if (dryRun) {
          if (willCancel) await assertCanCancelForTriage(recordId, viewer);
          return {
            dryRun: true,
            recordId,
            action,
            reason,
            resolution: 'wont_do',
            willSetStatus: willCancel ? 'cancelled' : null,
            hint: 'Ничего не изменено. Для отклонения повторите triage_record с dry_run=false.',
          };
        }
        // Сначала отменяем статус (с проверкой открытых подзадач и политики): при 409/400/403
        // ни data.resolution, ни комментарий не сохраняются (#636).
        let statusTo: string | null = null;
        if (willCancel) {
          await setStatusClosingChildren(recordId, 'cancelled', viewer, { resolution: 'wont_do' });
          statusTo = 'cancelled';
        }
        await updateRecordWithoutResult(recordId, { data: { resolution: 'wont_do' } }, viewer.userId);
        await addComment(recordId, `Разбор (отклонено): ${reason}`, viewer.userId, { viewer });
        return { ok: true, recordId, action, reason, resolution: 'wont_do', statusTo, commentPosted: true };
      }

      // action === 'duplicate'
      await assertLinkEndpointEditable(duplicateOfId!, 'Основная запись (duplicateOfId)', viewer);
      await assertTriageFieldsEditable(record.objectTypeId, viewer, ['resolution', 'duplicateOfId']);
      await assertDuplicateLinkAllowed(recordId, duplicateOfId!, viewer);
      const willCancel = record.statusKey !== 'cancelled';
      if (dryRun) {
        if (willCancel) await assertCanCancelForTriage(recordId, viewer);
        return {
          dryRun: true,
          recordId,
          action,
          duplicateOfId,
          reason,
          resolution: 'duplicate',
          willLink: true,
          willSetStatus: willCancel ? 'cancelled' : null,
          hint: 'Ничего не изменено. Для отметки дубликата повторите triage_record с dry_run=false.',
        };
      }
      // Сначала отменяем статус (после read-only проверки инвариантов дубля): при 409 из-за
      // открытых подзадач не создаётся связь duplicate, не пишется resolution и не уходит комментарий (#636).
      let statusTo: string | null = null;
      if (willCancel) {
        await setStatusClosingChildren(recordId, 'cancelled', viewer, { resolution: 'duplicate' });
        statusTo = 'cancelled';
      }
      await addLink(recordId, duplicateOfId!, 'duplicate' as LinkKind, viewer);
      await updateRecordWithoutResult(
        recordId,
        { data: { resolution: 'duplicate', duplicateOfId: duplicateOfId! } },
        viewer.userId,
      );
      await addComment(recordId, `Разбор (дубликат #${duplicateOfId}): ${reason}`, viewer.userId, { viewer });
      return {
        ok: true,
        recordId,
        action,
        duplicateOfId,
        reason,
        resolution: 'duplicate',
        linked: true,
        statusTo,
        commentPosted: true,
      };
    },
  },
];
