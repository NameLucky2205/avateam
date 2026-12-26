// MCP-инструменты бэклога и спринтов (GitLab #452, #457):
//   * чтение бэклога и спринтов с ёмкостью, скоростью и переносами;
//   * оценка одной задачи и массовая оценка пачкой (dry_run по умолчанию true);
//   * порядок очереди бэклога, добавление в спринт и возврат в бэклог;
//   * создание, редактирование, запуск и закрытие спринта с решением по каждой
//     незаконченной задаче (#405, dry_run по умолчанию true).
import { SPRINT_DROP_REASONS, type SprintDropReasonKey, t } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import { assertMayChangeTask, getRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { readScopeOf } from '../dev/project-access.js';
import { assertBoardManage, setEstimate } from '../dev/boards.js';
import { readBacklog, readBacklogArchive } from '../dev/backlog.js';
import { reorderBacklog } from '../dev/backlog-actions.js';
import {
  assignRecordsToSprint,
  closeBoardSprint,
  createBoardSprint,
  listBoardSprints,
  removeRecordsFromSprint,
  startBoardSprint,
  updateBoardSprint,
  type CloseBoardSprintOptions,
} from '../dev/board-sprints.js';
import {
  isSprintRecordDone,
  isSprintRecordIncomplete,
  type SprintCarryTo,
  type SprintTaskDecisionInput,
} from '../dev/board-sprints-types.js';
import { assertMayDrop, resolveDecisions } from '../dev/sprint-close.js';
import { readSprintFacts } from '../dev/sprint-facts.js';
import {
  asObject,
  FORBIDDEN,
  InvalidToolArgs,
  NOT_FOUND,
  optionalBoolean,
  optionalEnum,
  optionalId,
  optionalIdList,
  optionalNumber,
  optionalString,
  requireId,
  requireString,
  type McpTool,
} from './args.js';

const MAX_ESTIMATE_POINTS = 999;
const MAX_BATCH_IDS = 100;
const MAX_DECISIONS = 500;
const MAX_DECISION_NOTE_LEN = 500;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const CARRY_MODES: readonly SprintCarryTo[] = ['next_sprint', 'new_sprint', 'backlog'];
const DROP_REASON_KEYS: readonly SprintDropReasonKey[] = SPRINT_DROP_REASONS.map((r) => r.key);

const IDEMPOTENCY_PROP = {
  idempotencyKey: {
    type: 'string',
    minLength: 1,
    maxLength: 200,
    description: 'Ключ повтора (TTL 24ч): повторный запрос с тем же ключом и аргументами вернёт прежний ответ без создания дубля',
  },
} as const;

function parseEstimatePoints(obj: Record<string, unknown>, field = 'points'): number | null {
  if (!(field in obj)) {
    throw new InvalidToolArgs(t('Поле "{v0}" обязательно (число 0–{v1} или null, чтобы снять оценку)', { v0: field, v1: MAX_ESTIMATE_POINTS }), {
      code: 'missing_field',
      missing: [field],
      hint: t('Передайте число от 0 до {v0} или null в поле "{v1}".', { v0: MAX_ESTIMATE_POINTS, v1: field }),
    });
  }
  const raw = obj[field];
  if (raw === null) return null;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > MAX_ESTIMATE_POINTS) {
    throw new InvalidToolArgs(t('Поле "{v0}" должно быть числом от 0 до {v1} или null', { v0: field, v1: MAX_ESTIMATE_POINTS }), {
      code: 'invalid_args',
      hint: t('Укажите число очков в диапазоне 0..{v0} или null.', { v0: MAX_ESTIMATE_POINTS }),
    });
  }
  return n;
}

function parseOptionalNullableDay(obj: Record<string, unknown>, field: string): string | null | undefined {
  if (!(field in obj) || obj[field] === undefined) return undefined;
  if (obj[field] === null) return null;
  const raw = optionalString(obj, field);
  if (!raw || !ISO_DAY.test(raw)) {
    throw new InvalidToolArgs(t('Поле "{v0}" должно быть датой ГГГГ-ММ-ДД или null', { v0: field }), {
      code: 'invalid_args',
      hint: t('Передайте дату формата YYYY-MM-DD (например "2026-12-20") или null в поле "{v0}".', { v0: field }),
    });
  }
  return raw;
}

function requireRecordIdList(obj: Record<string, unknown>, field = 'recordIds'): number[] {
  const list = optionalIdList(obj, field);
  if (!list || list.length === 0) {
    throw new InvalidToolArgs(t('Поле "{v0}" обязательно и должно содержать хотя бы один id задачи', { v0: field }), {
      code: 'missing_field',
      missing: [field],
      hint: t('Передайте непустой массив id задач (до {v0} шт.) в "{v1}".', { v0: MAX_BATCH_IDS, v1: field }),
    });
  }
  const unique = [...new Set(list)];
  if (unique.length > MAX_BATCH_IDS) {
    throw new InvalidToolArgs(t('Слишком много задач в "{v0}" (максимум {v1})', { v0: field, v1: MAX_BATCH_IDS }), {
      code: 'invalid_args',
      hint: t('Разбейте список "{v0}" на пачки не более {v1} задач.', { v0: field, v1: MAX_BATCH_IDS }),
    });
  }
  return unique;
}

function safeUserError(e: unknown, fallback: string): string {
  if (e && typeof e === 'object') {
    const obj = e as { status?: unknown; message?: unknown };
    if (typeof obj.status === 'number' && obj.status >= 400 && obj.status < 500 && typeof obj.message === 'string' && obj.message) {
      return obj.message;
    }
  }
  return fallback;
}

function parseSprintDecisions(raw: unknown): SprintTaskDecisionInput[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new InvalidToolArgs('Поле "decisions" должно быть массивом решений по задачам', {
      code: 'invalid_args',
      hint: 'Передайте массив объектов { recordId, to: "sprint" | "backlog" | "drop", reason?, note?, closeChildren? }.',
    });
  }
  if (raw.length > MAX_DECISIONS) {
    throw new InvalidToolArgs(t('Слишком много решений в "decisions" (максимум {v0})', { v0: MAX_DECISIONS }), {
      code: 'invalid_args',
      hint: t('Передайте не более {v0} элементов в "decisions".', { v0: MAX_DECISIONS }),
    });
  }
  return raw.map((entry, idx) => {
    const item = asObject(entry);
    const recordId = requireId(item, 'recordId');
    const to = optionalEnum(item, 'to', ['sprint', 'backlog', 'drop'] as const);
    if (!to) {
      throw new InvalidToolArgs(t('decisions[{v0}].to обязательно: sprint, backlog или drop', { v0: idx }), {
        code: 'missing_field',
        missing: [`decisions[${idx}].to`],
        allowed: ['sprint', 'backlog', 'drop'],
      });
    }
    const reason = optionalEnum(item, 'reason', DROP_REASON_KEYS);
    if (to === 'drop' && !reason) {
      throw new InvalidToolArgs(t('Для decisions[{v0}] с to="drop" обязательно укажите причину reason', { v0: idx }), {
        code: 'missing_field',
        missing: [`decisions[${idx}].reason`],
        allowed: [...DROP_REASON_KEYS],
        hint: t('Допустимые причины: {v0}.', { v0: DROP_REASON_KEYS.join(', ') }),
      });
    }
    const note = optionalString(item, 'note')?.trim();
    if (note && note.length > MAX_DECISION_NOTE_LEN) {
      throw new InvalidToolArgs(t('decisions[{v0}].note длиннее {v1} символов', { v0: idx, v1: MAX_DECISION_NOTE_LEN }), {
        code: 'invalid_args',
        hint: t('Сократите комментарий decisions[{v0}].note до {v1} символов.', { v0: idx, v1: MAX_DECISION_NOTE_LEN }),
      });
    }
    const closeChildren = optionalBoolean(item, 'closeChildren');
    return {
      recordId,
      to,
      ...(reason ? { reason } : {}),
      ...(note ? { note } : {}),
      ...(closeChildren !== undefined ? { closeChildren } : {}),
    };
  });
}

async function assertMayEditEstimate(recordId: number, viewer: Viewer): Promise<{ id: number; title: string; currentEstimate: number | null }> {
  const rec = await getRecord(recordId, viewer);
  if (!rec) throw NOT_FOUND(`Задача #${recordId}`);
  if (rec.objectTypeKey && !(await can(rec.objectTypeKey, viewer.role, 'edit'))) {
    throw FORBIDDEN('Недостаточно прав: редактирование записей этого типа запрещено');
  }
  await assertMayChangeTask(recordId, viewer.userId);
  const raw = (rec.data as Record<string, unknown> | null)?.estimate;
  const currentEstimate = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  return { id: rec.id, title: rec.title, currentEstimate };
}

async function assertWritableContinuousBoard(boardId: number, acc: number): Promise<void> {
  const board = (await pool.query<{ id: number | string; kind: string; closedAt: string | null }>(
    'SELECT id, kind, closed_at AS "closedAt" FROM boards WHERE id = $1 AND account_id = $2',
    [boardId, acc],
  )).rows[0];
  if (!board) throw NOT_FOUND('Доска');
  if (board.closedAt) {
    throw Object.assign(new Error('Доска закрыта — изменения недоступны'), { status: 400, code: 'board_closed' });
  }
  if (board.kind === 'sprint') {
    throw Object.assign(new Error('Спринты внутри доски доступны только для постоянных досок'), {
      status: 400,
      code: 'board_not_continuous',
    });
  }
}

async function previewCloseSprint(
  boardId: number,
  sprintId: number,
  opts: CloseBoardSprintOptions,
  viewer: Viewer,
): Promise<Record<string, unknown>> {
  await assertBoardManage(boardId, viewer);
  await assertMayDrop(opts.decisions, viewer);
  const acc = await accountId();
  await assertWritableContinuousBoard(boardId, acc);
  const sprint = (await pool.query<{ id: number | string; name: string; state: string }>(
    'SELECT id, name, state FROM dev_board_sprints WHERE id = $1 AND board_id = $2 AND account_id = $3',
    [sprintId, boardId, acc],
  )).rows[0];
  if (!sprint) throw NOT_FOUND('Спринт');
  if (sprint.state === 'closed') {
    throw Object.assign(new Error('Спринт уже завершён'), { status: 400, code: 'sprint_already_closed' });
  }
  const visibility = await readScopeOf(viewer);
  const params: unknown[] = [acc, boardId, sprintId];
  const visibleSql = `(TRUE ${recordReadScopeSql(viewer, params, visibility)})`;
  const rows = (await pool.query<{
    id: number | string;
    title: string;
    statusKey: string | null;
    statusActive: boolean | null;
    columnStage: string | null;
    visible: boolean;
  }>(
    `SELECT r.id, r.title, st.key AS "statusKey", st.active AS "statusActive",
            bc.stage AS "columnStage", ${visibleSql} AS visible
       FROM dev_sprint_records sr
       JOIN records r ON r.id = sr.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
       LEFT JOIN statuses st ON st.id = r.status_id
       JOIN record_locations rl ON rl.account_id = $1 AND rl.board_id = $2 AND rl.record_id = r.id
       LEFT JOIN board_columns bc ON bc.id = rl.column_id AND bc.account_id = $1
      WHERE sr.account_id = $1 AND sr.sprint_id = $3
      ORDER BY sr.added_at ASC, r.id ASC`,
    params,
  )).rows;

  const visibleIds = new Set<number>(rows.filter((r) => r.visible === true).map((r) => Number(r.id)));
  const titles = new Map<number, string>(
    rows.filter((r) => r.visible === true).map((r) => [Number(r.id), r.title]),
  );
  const completedIds = rows.filter(isSprintRecordDone).map((r) => Number(r.id));
  const incompleteIds = rows.filter(isSprintRecordIncomplete).map((r) => Number(r.id));
  const carryTo: SprintCarryTo = opts.carryTo ?? 'backlog';
  const resolved = resolveDecisions(incompleteIds, opts.decisions, carryTo);
  const visibleDecisions = resolved
    .filter((d) => visibleIds.has(d.recordId))
    .map((d) => ({ ...d, title: titles.get(d.recordId) ?? null }));

  return {
    dryRun: true,
    boardId,
    sprintId,
    sprintName: sprint.name,
    carryTo,
    totalTasks: rows.length,
    completedCount: completedIds.length,
    incompleteCount: incompleteIds.length,
    decisions: visibleDecisions,
    hiddenIncompleteCount: resolved.length - visibleDecisions.length,
    hint: 'Ничего не изменено. Проверьте список решений и повторите close_sprint с dry_run=false.',
  };
}

export const sprintTools: McpTool[] = [
  {
    name: 'get_backlog',
    description:
      'Прочитать бэклог проекта: очередь задач по порядку с оценками и переносами, вехи, открытые спринты с ёмкостью и скорость команды (velocity). '
      + 'Опционально includeArchive=true добавит архивные задачи бэклога.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', minimum: 1, description: 'id проекта' },
        includeArchive: { type: 'boolean', description: 'Добавить задачи из архива бэклога (по умолчанию false)' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const projectId = requireId(obj, 'projectId');
      const includeArchive = optionalBoolean(obj, 'includeArchive') ?? false;
      const backlog = await readBacklog(projectId, viewer);
      if (!includeArchive) return backlog;
      const archived = await readBacklogArchive(projectId, viewer);
      return { ...backlog, archived: archived.items };
    },
  },
  {
    name: 'list_sprints',
    description:
      'Список спринтов постоянной доски с состоянием (planned/active/closed), датами, целью, ёмкостью (capacity), составом задач и статистикой; '
      + 'при includeFacts=true (по умолчанию) добавляет скорость команды, возвраты и число переносов задач между спринтами.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id постоянной доски (см. list_boards)' },
        includeFacts: { type: 'boolean', description: 'Включить скорость (velocity), возвраты и переносы (по умолчанию true)' },
      },
      required: ['boardId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const includeFacts = optionalBoolean(obj, 'includeFacts') ?? true;
      const sprints = await listBoardSprints(boardId, viewer);
      if (!includeFacts) return { boardId, sprints };
      const facts = await readSprintFacts(boardId, viewer);
      return { boardId, sprints, facts };
    },
  },
  {
    name: 'set_estimate',
    description:
      'Поставить или снять оценку задачи в очках (0–999 или null). Соблюдает права редактирования задачи, закрытие доски и права на поле estimate.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id задачи' },
        points: { type: ['number', 'null'], minimum: 0, maximum: MAX_ESTIMATE_POINTS, description: 'Оценка в очках (0–999) или null — снять оценку' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['recordId', 'points'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const points = parseEstimatePoints(obj, 'points');
      await assertMayEditEstimate(recordId, viewer);
      const ok = await setEstimate(recordId, points, viewer);
      if (!ok) throw NOT_FOUND(`Задача #${recordId}`);
      return { ok: true, recordId, points };
    },
  },
  {
    name: 'bulk_set_estimate',
    description:
      'Массово поставить или снять оценку сразу для списка задач (до 100 шт.). '
      + 'По умолчанию dry_run=true: сначала показывает список задач с текущими и новыми оценками без изменений; '
      + 'для записи повторите с dry_run=false.',
    inputSchema: {
      type: 'object',
      properties: {
        recordIds: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: MAX_BATCH_IDS, description: 'Список id задач' },
        points: { type: ['number', 'null'], minimum: 0, maximum: MAX_ESTIMATE_POINTS, description: 'Новая оценка в очках (0–999) или null' },
        dry_run: { type: 'boolean', description: 'true (по умолчанию) — показать затронутые задачи без изменений; false — применить' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['recordIds', 'points'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordIds = requireRecordIdList(obj, 'recordIds');
      const points = parseEstimatePoints(obj, 'points');
      const dryRun = optionalBoolean(obj, 'dry_run') ?? true;

      const items: Array<{ recordId: number; title: string; currentEstimate: number | null; nextEstimate: number | null }> = [];
      for (const id of recordIds) {
        const meta = await assertMayEditEstimate(id, viewer);
        items.push({ recordId: meta.id, title: meta.title, currentEstimate: meta.currentEstimate, nextEstimate: points });
      }
      if (dryRun) {
        return {
          dryRun: true,
          count: items.length,
          points,
          items,
          hint: 'Ничего не изменено. Проверьте список задач и повторите bulk_set_estimate с dry_run=false.',
        };
      }
      const updated: number[] = [];
      const failed: Array<{ recordId: number; error: string }> = [];
      for (const id of recordIds) {
        try {
          const ok = await setEstimate(id, points, viewer);
          if (ok) updated.push(id);
          else failed.push({ recordId: id, error: 'Задача не найдена' });
        } catch (e) {
          failed.push({ recordId: id, error: safeUserError(e, 'Ошибка сохранения оценки') });
        }
      }
      return { dryRun: false, ok: failed.length === 0, points, updated, failed };
    },
  },
  {
    name: 'reorder_backlog',
    description:
      'Поменять порядок задачи в очереди бэклога: поставить строго после afterId и/или перед beforeId. '
      + 'Укажите хотя бы одного соседа (afterId или beforeId).',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id переставляемой задачи' },
        afterId: { type: ['integer', 'null'], minimum: 1, description: 'id задачи, после которой поставить (или null — в начало)' },
        beforeId: { type: ['integer', 'null'], minimum: 1, description: 'id задачи, перед которой поставить (или null — в конец)' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const afterId = optionalId(obj, 'afterId') ?? null;
      const beforeId = optionalId(obj, 'beforeId') ?? null;
      if (afterId == null && beforeId == null) {
        throw new InvalidToolArgs('Укажите хотя бы одного соседа: afterId или beforeId', {
          code: 'missing_field',
          missing: ['afterId', 'beforeId'],
          hint: 'Прочитайте порядок через get_backlog и передайте id соседней задачи в afterId и/или beforeId.',
        });
      }
      await reorderBacklog(recordId, { afterId, beforeId }, viewer);
      return { ok: true, recordId, afterId, beforeId };
    },
  },
  {
    name: 'create_sprint',
    description:
      'Создать новый запланированный спринт на постоянной доске разработки (требует право управления доской). '
      + 'Можно сразу передать goal, startsOn, endsOn, capacity и начальный список recordIds.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id постоянной доски' },
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'Название спринта' },
        goal: { type: 'string', maxLength: 2000, description: 'Цель спринта' },
        startsOn: { type: 'string', description: 'Дата начала, ГГГГ-ММ-ДД' },
        endsOn: { type: 'string', description: 'Дата окончания, ГГГГ-ММ-ДД' },
        capacity: { type: 'number', minimum: 0.1, maximum: 10000, description: 'Ёмкость спринта в очках' },
        recordIds: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: MAX_BATCH_IDS, description: 'Начальный список задач спринта' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['boardId', 'name'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const name = requireString(obj, 'name');
      const goal = optionalString(obj, 'goal');
      const startsOn = parseOptionalNullableDay(obj, 'startsOn');
      const endsOn = parseOptionalNullableDay(obj, 'endsOn');
      const capacity = optionalNumber(obj, 'capacity');
      const rawRecordIds = optionalIdList(obj, 'recordIds');
      const recordIds = rawRecordIds ? [...new Set(rawRecordIds)] : undefined;
      if (recordIds && recordIds.length > MAX_BATCH_IDS) {
        throw new InvalidToolArgs(t('Слишком много задач в "recordIds" (максимум {v0})', { v0: MAX_BATCH_IDS }), {
          code: 'invalid_args',
          hint: t('Передайте не более {v0} задач в "recordIds".', { v0: MAX_BATCH_IDS }),
        });
      }
      return createBoardSprint(boardId, viewer.userId, { name, goal, startsOn, endsOn, capacity, recordIds }, viewer);
    },
  },
  {
    name: 'update_sprint',
    description:
      'Изменить параметры спринта: название, цель, даты startsOn/endsOn, ёмкость capacity или текст ретроспективы. '
      + 'У идущего спринта нельзя стереть уже заполненные обязательные поля.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id доски' },
        sprintId: { type: 'integer', minimum: 1, description: 'id спринта' },
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'Новое название' },
        goal: { type: ['string', 'null'], maxLength: 2000, description: 'Цель спринта' },
        startsOn: { type: ['string', 'null'], description: 'Дата начала, ГГГГ-ММ-ДД или null' },
        endsOn: { type: ['string', 'null'], description: 'Дата окончания, ГГГГ-ММ-ДД или null' },
        capacity: { type: ['number', 'null'], minimum: 0.1, maximum: 10000, description: 'Ёмкость в очках или null' },
        retrospective: { type: ['string', 'null'], maxLength: 10000, description: 'Текст ретроспективы' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['boardId', 'sprintId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const sprintId = requireId(obj, 'sprintId');
      const patch = {
        ...(obj.name !== undefined ? { name: requireString(obj, 'name') } : {}),
        ...(obj.goal !== undefined ? { goal: obj.goal === null ? null : optionalString(obj, 'goal') } : {}),
        ...(obj.startsOn !== undefined ? { startsOn: parseOptionalNullableDay(obj, 'startsOn') } : {}),
        ...(obj.endsOn !== undefined ? { endsOn: parseOptionalNullableDay(obj, 'endsOn') } : {}),
        ...(obj.capacity !== undefined ? { capacity: obj.capacity === null ? null : optionalNumber(obj, 'capacity') } : {}),
        ...(obj.retrospective !== undefined ? { retrospective: obj.retrospective === null ? null : optionalString(obj, 'retrospective') } : {}),
      };
      return updateBoardSprint(boardId, sprintId, viewer.userId, patch, viewer);
    },
  },
  {
    name: 'sprint_assign',
    description:
      'Взять одну или несколько задач в спринт (добавленные в уже идущий спринт отмечаются как «вне плана»). '
      + 'Поддерживает dry_run=true для предварительного просмотра без изменений.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id доски' },
        sprintId: { type: 'integer', minimum: 1, description: 'id спринта (planned или active)' },
        recordIds: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: MAX_BATCH_IDS, description: 'Список id задач' },
        dry_run: { type: 'boolean', description: 'true — показать список задач и спринт без изменений (по умолчанию false)' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['boardId', 'sprintId', 'recordIds'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const sprintId = requireId(obj, 'sprintId');
      const recordIds = requireRecordIdList(obj, 'recordIds');
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;
      if (dryRun) {
        const sprints = await listBoardSprints(boardId, viewer);
        const sprint = sprints.find((s) => s.id === sprintId);
        if (!sprint) throw NOT_FOUND('Спринт');
        if (sprint.state === 'closed') {
          throw Object.assign(new Error('Спринт уже завершён'), { status: 400, code: 'sprint_already_closed' });
        }
        const records = await Promise.all(recordIds.map(async (id) => {
          const rec = await getRecord(id, viewer);
          if (!rec) throw NOT_FOUND(`Задача #${id}`);
          await assertMayChangeTask(id, viewer.userId);
          return { recordId: rec.id, title: rec.title, alreadyInSprint: sprint.recordIds.includes(rec.id) };
        }));
        return {
          dryRun: true,
          boardId,
          sprintId,
          sprintName: sprint.name,
          sprintState: sprint.state,
          willMarkLate: sprint.state === 'active',
          records,
          hint: 'Ничего не изменено. Для добавления в спринт повторите sprint_assign с dry_run=false.',
        };
      }
      return assignRecordsToSprint(boardId, sprintId, viewer.userId, recordIds, viewer);
    },
  },
  {
    name: 'sprint_remove',
    description:
      'Убрать одну или несколько задач из спринта обратно в бэклог. Поддерживает dry_run=true для предпросмотра.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id доски' },
        sprintId: { type: 'integer', minimum: 1, description: 'id спринта (planned или active)' },
        recordIds: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: MAX_BATCH_IDS, description: 'Список id задач' },
        dry_run: { type: 'boolean', description: 'true — показать какие задачи будут убраны без изменений (по умолчанию false)' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['boardId', 'sprintId', 'recordIds'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const sprintId = requireId(obj, 'sprintId');
      const recordIds = requireRecordIdList(obj, 'recordIds');
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;
      if (dryRun) {
        const sprints = await listBoardSprints(boardId, viewer);
        const sprint = sprints.find((s) => s.id === sprintId);
        if (!sprint) throw NOT_FOUND('Спринт');
        if (sprint.state === 'closed') {
          throw Object.assign(new Error('Спринт уже завершён'), { status: 400, code: 'sprint_already_closed' });
        }
        for (const id of recordIds) await assertMayChangeTask(id, viewer.userId);
        return {
          dryRun: true,
          boardId,
          sprintId,
          sprintName: sprint.name,
          recordIds,
          inSprintCount: recordIds.filter((id) => sprint.recordIds.includes(id)).length,
          hint: 'Ничего не изменено. Для возврата в бэклог повторите sprint_remove с dry_run=false.',
        };
      }
      return removeRecordsFromSprint(boardId, sprintId, viewer.userId, recordIds, viewer);
    },
  },
  {
    name: 'start_sprint',
    description:
      'Запустить запланированный спринт (требует право управления доской). Спринт должен иметь даты startsOn/endsOn, цель goal и ёмкость capacity; '
      + 'на доске не должно быть другого активного спринта.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id доски' },
        sprintId: { type: 'integer', minimum: 1, description: 'id запланированного спринта' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['boardId', 'sprintId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const sprintId = requireId(obj, 'sprintId');
      return startBoardSprint(boardId, sprintId, viewer.userId, viewer);
    },
  },
  {
    name: 'close_sprint',
    description:
      'Завершить спринт с решением по каждой незаконченной задаче (GitLab #405): перенести в спринт (sprint), вернуть в бэклог (backlog) '
      + 'или убрать в архив с причиной (drop + reason). Необратимое действие: по умолчанию dry_run=true — сначала показывает расчёт решений '
      + 'без закрытия; для фактического закрытия повторите с dry_run=false.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id доски' },
        sprintId: { type: 'integer', minimum: 1, description: 'id спринта' },
        carryTo: { type: 'string', enum: [...CARRY_MODES], description: 'Куда по умолчанию переносить незаконченные: backlog (по умолчанию), next_sprint или new_sprint' },
        targetSprintId: { type: 'integer', minimum: 1, description: 'id целевого спринта при carryTo="next_sprint"' },
        newSprintName: { type: 'string', maxLength: 200, description: 'Название нового спринта при carryTo="new_sprint"' },
        goalAchieved: { type: 'boolean', description: 'Достигнута ли цель спринта' },
        retrospective: { type: 'string', maxLength: 10000, description: 'Заметки ретроспективы' },
        decisions: {
          type: 'array',
          description: 'Явные решения по незаконченным задачам: [{ recordId, to: "sprint"|"backlog"|"drop", reason?, note?, closeChildren? }]',
          items: {
            type: 'object',
            properties: {
              recordId: { type: 'integer', minimum: 1 },
              to: { type: 'string', enum: ['sprint', 'backlog', 'drop'] },
              reason: { type: 'string', enum: [...DROP_REASON_KEYS] },
              note: { type: 'string', maxLength: 500 },
              closeChildren: { type: 'boolean' },
            },
            required: ['recordId', 'to'],
            additionalProperties: false,
          },
        },
        dry_run: { type: 'boolean', description: 'true (по умолчанию) — предпросмотр закрытия без изменений; false — закрыть спринт' },
        ...IDEMPOTENCY_PROP,
      },
      required: ['boardId', 'sprintId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const sprintId = requireId(obj, 'sprintId');
      const carryTo = optionalEnum(obj, 'carryTo', CARRY_MODES) ?? 'backlog';
      const targetSprintId = optionalId(obj, 'targetSprintId') ?? null;
      const newSprintName = optionalString(obj, 'newSprintName')?.trim() || null;
      const goalAchieved = optionalBoolean(obj, 'goalAchieved');
      const retrospective = optionalString(obj, 'retrospective');
      const decisions = parseSprintDecisions(obj.decisions);
      const dryRun = optionalBoolean(obj, 'dry_run') ?? true;

      const closeOpts: CloseBoardSprintOptions = {
        carryTo,
        targetSprintId,
        newSprintName,
        ...(goalAchieved !== undefined ? { goalAchieved } : {}),
        ...(retrospective !== undefined ? { retrospective } : {}),
        ...(decisions !== undefined ? { decisions } : {}),
      };

      if (dryRun) return previewCloseSprint(boardId, sprintId, closeOpts, viewer);
      return closeBoardSprint(boardId, sprintId, viewer.userId, closeOpts, viewer);
    },
  },
];
