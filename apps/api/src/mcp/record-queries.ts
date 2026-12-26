import { z } from 'zod';
import { zonedDayStart, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import type { FilterItem } from '../filter.js';
import { formatLocalDateTime } from '../local-dates.js';
import { dayTimeZone } from '../overdue.js';
import { getFunnel, listRecords, searchRecordsByFilter, type Viewer } from '../records.js';
import { userTimezone } from '../user-timezone.js';
import { InvalidToolArgs, NOT_FOUND, type McpTool } from './args.js';

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const MAX_DAYS = 365;
const MAX_PAGE = 10_000;
const positiveId = z.number().int().positive().safe();
const key = z.string().trim().min(1).max(200);
const dateTime = z.string().datetime({ offset: true });
const limit = z.number().int().min(1).max(MAX_LIST_LIMIT).default(DEFAULT_LIST_LIMIT);
const recordFilters = { statusKey: key.optional(), assigneeId: positiveId.optional(), projectId: positiveId.optional() };
const recordFilterProperties = {
  statusKey: { type: 'string', description: 'Ключ статуса' },
  assigneeId: { type: 'integer', minimum: 1, description: 'id исполнителя (не участника или наблюдателя)' },
  projectId: { type: 'integer', minimum: 1, description: 'id проекта' },
};
const objectTypeProperty = { type: 'string', description: 'Ключ типа объекта (см. list_object_types)' };
const limitProperty = { type: 'integer', minimum: 1, maximum: MAX_LIST_LIMIT, default: DEFAULT_LIST_LIMIT };

function recordFilterItems(input: { statusKey?: string; assigneeId?: number; projectId?: number }): FilterItem[] {
  const items: FilterItem[] = [];
  if (input.statusKey !== undefined) items.push({ field: 'statusKey', op: 'eq', value: input.statusKey });
  if (input.assigneeId !== undefined) items.push({ field: 'assigneeId', op: 'eq', value: input.assigneeId });
  if (input.projectId !== undefined) items.push({ field: 'projectId', op: 'eq', value: input.projectId });
  return items;
}

const listRecordsInput = z.object({
  objectTypeKey: key, ...recordFilters, limit, dueFrom: dateTime.optional(), dueBefore: dateTime.optional(),
}).strict();

export const listRecordsTool: McpTool = {
  name: 'list_records',
  description: 'Список записей заданного типа с учётом прав пользователя. Фильтры сочетаются: статус, исполнитель, проект и срок [dueFrom, dueBefore). '
    + 'Для задач срез по умолчанию «Мои»; при явном assigneeId сотрудник может отобрать всех видимых исполнителей. Возвращает массив записей.',
  inputSchema: {
    type: 'object',
    properties: {
      objectTypeKey: objectTypeProperty, ...recordFilterProperties, limit: limitProperty,
      dueFrom: { type: 'string', format: 'date-time', description: 'Срок от (включительно, ISO-8601 с часовым поясом)' },
      dueBefore: { type: 'string', format: 'date-time', description: 'Срок до (не включительно, ISO-8601 с часовым поясом)' },
    },
    required: ['objectTypeKey'],
    additionalProperties: false,
  },
  handler: async (args, viewer) => {
    const input = listRecordsInput.parse(args);
    const { objectTypeKey, dueFrom, dueBefore, assigneeId, limit } = input;
    if (dueFrom && dueBefore && Date.parse(dueFrom) >= Date.parse(dueBefore)) {
      throw new InvalidToolArgs('dueFrom должен быть раньше dueBefore');
    }
    const items = recordFilterItems(input);
    if (dueFrom) items.push({ field: 'dueAt', op: 'gte', value: dueFrom });
    if (dueBefore) items.push({ field: 'dueAt', op: 'lt', value: dueBefore });
    if (!items.length) return listRecords(objectTypeKey, viewer, { limit });
    const result = await searchRecordsByFilter(viewer, {
      objectTypeKey, limit, withTotal: false, filter: { logic: 'AND', items },
      taskScope: assigneeId !== undefined && viewer.isStaff !== false ? 'all' : 'mine',
    });
    return result.data;
  },
};

const deadlinesInput = z.object({
  mode: z.enum(['overdue', 'upcoming']), days: z.number().int().min(1).max(MAX_DAYS).optional(),
  objectTypeKey: key.optional(), ...recordFilters, limit, page: z.number().int().min(1).max(MAX_PAGE).default(1),
}).strict();

async function recordDeadlines(args: unknown, viewer: Viewer) {
  const input = deadlinesInput.parse(args);
  const { mode, days = 7, objectTypeKey, page, limit } = input;
  if (mode === 'overdue' && input.days !== undefined) throw new InvalidToolArgs('days применяется только в режиме upcoming');
  const timeZone = await dayTimeZone();
  const now = new Date();
  const todayStart = zonedDayStart(now, timeZone).toISOString();
  const items: FilterItem[] = [
    { field: 'lifeState', op: 'eq', value: 'open' },
    { field: 'deleteRequestedAt', op: 'is_null' },
    ...recordFilterItems(input),
  ];
  let from: string | null = null;
  let before = todayStart;
  if (mode === 'upcoming') {
    const local = zonedParts(now, timeZone);
    const endDate = new Date(Date.UTC(local.year, local.month - 1, local.day + days));
    from = todayStart;
    before = zonedTimeToInstant(timeZone, endDate.getUTCFullYear(), endDate.getUTCMonth() + 1, endDate.getUTCDate()).toISOString();
    items.push({ field: 'dueAt', op: 'gte', value: from });
  }
  items.push({ field: 'dueAt', op: 'lt', value: before });
  const result = await searchRecordsByFilter(viewer, {
    objectTypeKey, taskScope: viewer.isStaff === false ? 'mine' : 'all', filter: { logic: 'AND', items },
    sort: [{ field: 'dueAt', dir: 'asc' }], page, limit,
  });
  const displayZone = await userTimezone(viewer.userId);
  return {
    ...result, mode, from, before, timeZone, displayZone,
    data: result.data.map(({ id, title, objectTypeKey, statusKey, statusName, dueAt, projectId, projectName }) => ({
      id, title, objectTypeKey, statusKey, statusName, dueAt, projectId, projectName,
      dueAtLocal: formatLocalDateTime(dueAt, displayZone),
    })),
  };
}

export const recordQueryTools: McpTool[] = [
  {
    name: 'list_record_deadlines',
    description: 'Сроки открытых видимых записей: overdue — до начала сегодняшнего дня; upcoming — N календарных дней, включая сегодня, в поясе организации. '
      + 'Фильтры по типу, статусу, исполнителю и проекту. Возвращает ближайший срок первым, границы отбора, локальные сроки и meta с total, page, limit. '
      + 'Для собственных задач есть my_tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['overdue', 'upcoming'] },
        days: { type: 'integer', minimum: 1, maximum: MAX_DAYS, description: 'Только upcoming, по умолчанию 7' },
        objectTypeKey: objectTypeProperty, ...recordFilterProperties,
        page: { type: 'integer', minimum: 1, maximum: MAX_PAGE, default: 1 },
        limit: limitProperty,
      },
      required: ['mode'],
      additionalProperties: false,
    },
    handler: recordDeadlines,
  },
  {
    name: 'get_deal_funnel',
    description: 'Воронка видимых сделок как в интерфейсе: byStatus — этапы с количеством (count), суммой (sum) и количеством сделок с доступной суммой (withAmount). '
      + 'Если поле суммы скрыто для роли, суммы не раскрываются.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (args, viewer) => {
      z.object({}).strict().parse(args === undefined ? {} : args);
      const funnel = await getFunnel('deal', viewer);
      if (!funnel) throw NOT_FOUND('Воронка сделок');
      return { byStatus: funnel.byStatus };
    },
  },
];
