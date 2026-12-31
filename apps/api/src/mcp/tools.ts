import { pool } from '../db.js';
import { listObjectTypes, accountId } from '../metamodel.js';
import {
  getRecord, createRecord, updateRecordWithoutResult, addComment, setStatus, isRecordAuditor,
  recordReadScopeSql, type Viewer, assertMayChangeTask,
} from '../records.js';
import { searchRecords } from '../search.js';
import { listMyTasks, MY_TASKS_DUE, type MyTasksDue } from '../my-tasks.js';
import { addTimeEntry, MAX_MINUTES } from '../time.js';
import { logTokens, MAX_CACHED_PER_ENTRY, MAX_TOKENS_PER_ENTRY } from '../agent-usage.js';
import { attachCommit } from '../record-commits.js';
import { can } from '../permissions.js';
import { saveRecordPage } from '../record-page/model.js';
import { formattingTodo, validateBugCreation } from './agent-rules.js';
import { taskPresetSchema, taskTemplateIdSchema } from '../task-template-presets.js';
import { planningTools } from './planning.js';
import { bugTools } from './bugs.js';
import { mailTools } from './mail-tools.js';
import { mailRuleTools } from './mail-rule-tools.js';
import { listRecordsTool, recordQueryTools } from './record-queries.js';
import { contractTools } from './contract-tools.js';
import { activityTools } from './activity-tools.js';
import { wikiTools } from './wiki-tools.js';
import { linkTools } from './link-tools.js';
import { attachmentTools } from './attachment-tools.js';
import { inboxTools } from './inbox-tools.js';
import { sprintTools } from './sprint-tools.js';
import { codePathTools } from './code-path-tools.js';
import { releaseTools } from './release-tools.js';
import { reportTools } from './report-tools.js';
import { actionLogTools } from './action-log.js';
import { previewSetStatus } from './status-preview.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { setStatusClosingChildren } from '../records-open-children.js';
import {
  asObject, requireString, optionalString, requireId, optionalLimit, optionalRecord, optionalBoolean,
  InvalidToolArgs, NOT_FOUND, FORBIDDEN, type McpTool, type JsonSchema,
} from './args.js';
import {
  normalizeTaskComponent, normalizeTaskDiscipline, normalizeTaskEnvironment, normalizeTaskSeverity, TASK_DISCIPLINES,
  recordCreateSchema, recordUpdateSchema, TASK_RETURN_REASON_KEYS, TASK_SEVERITIES, isTaskReturnReason,
  t as tr,
} from '@avateam/shared';

// Разбор аргументов и типы инструмента живут в ./args.ts — там же, откуда их
// берут инструменты планирования. Реэкспорт оставлен, чтобы вызывающие
// (routes.ts, тесты) не переучивались на второй источник одного и того же.
export { InvalidToolArgs, type McpTool, type JsonSchema };

// MCP-инструменты: тонкая обёртка над существующими функциями записей/поиска/
// метамодели под правами Viewer. SQL здесь НЕ дублируется — вся бизнес-логика и
// RBAC живут в ../records.js, ../search.js, ../metamodel.js, ../permissions.js.
//
// Каждый инструмент: { name, description, inputSchema (JSON Schema для MCP),
// handler(args, viewer) }. handler сам валидирует args (внешний AI = недоверенный
// ввод) и сам проверяет детальные права (create/edit) — как HTTP-роуты в server.ts.

// ─── Хелперы, специфичные для этих инструментов ──────────────────────────────

/** Минуты: целое от 1 до недели — тот же предел, что проверяет time.ts. */
function requireMinutes(obj: Record<string, unknown>, field: string): number {
  const raw = obj[field];
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n <= 0 || n > MAX_MINUTES) {
    throw new InvalidToolArgs(tr('Поле "{v0}" должно быть целым числом минут от 1 до {v1}', { v0: field, v1: MAX_MINUTES }));
  }
  return n;
}

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

const PROJECT_VISIBILITY_SCHEMA = {
  type: 'object',
  description: 'Доступ к проекту: всем сотрудникам, только создателю или выбранным людям',
  properties: {
    mode: { type: 'string', enum: ['all', 'private', 'selected'] },
    userIds: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 200 },
  },
  required: ['mode'],
  additionalProperties: false,
};

const CREATE_TASK_META_SCHEMA = {
  severity: {
    type: 'string',
    enum: [...TASK_SEVERITIES],
    description: 'Серьёзность: P0 (критичный), P1 (высокий), P2 (средний), P3 (низкий). Сохраняется в data.severity',
  },
  component: {
    type: 'string',
    description: 'Компонент (api, web, db, git, mail, calendar, helpdesk, crm, wiki, mcp, infra, security, qa, other или свой). Сохраняется в data.component',
  },
  environment: {
    type: 'string',
    description: 'Окружение (prod, staging, dev, local или стенд, например saastest). Сохраняется в data.environment',
  },
  discipline: {
    type: 'string',
    enum: [...TASK_DISCIPLINES],
    description: 'Направление работы: frontend, backend, mobile, devops, qa, design, motion, management, content, docs. Сохраняется в data.discipline',
  },
};

const UPDATE_TASK_META_SCHEMA = {
  severity: {
    type: ['string', 'null'],
    description: 'Серьёзность: P0 (критичный), P1 (высокий), P2 (средний), P3 (низкий); null — снять. Сохраняется в data.severity',
  },
  component: {
    type: ['string', 'null'],
    description: 'Компонент (api, web, db, git, mail, calendar, helpdesk, crm, wiki, mcp, infra, security, qa, other или свой); null — снять. Сохраняется в data.component',
  },
  environment: {
    type: ['string', 'null'],
    description: 'Окружение (prod, staging, dev, local или стенд, например saastest); null — снять. Сохраняется в data.environment',
  },
  discipline: {
    type: ['string', 'null'],
    description: 'Направление работы: frontend, backend, mobile, devops, qa, design, motion, management, content, docs; null — снять. Сохраняется в data.discipline',
  },
};

/**
 * Нормализует и сливает severity/component/environment из data и верхнеуровневых
 * аргументов (последний источник имеет приоритет). Возвращает новый объект data.
 */
function mergeTaskMetaIntoData(
  baseData: Record<string, unknown> | undefined,
  sources: ReadonlyArray<Record<string, unknown> | undefined>,
  opts: { allowNull: boolean },
): Record<string, unknown> | undefined {
  let hasSev = false;
  let rawSev: unknown;
  let hasComp = false;
  let rawComp: unknown;
  let hasEnv = false;
  let rawEnv: unknown;
  let hasDisc = false;
  let rawDisc: unknown;

  for (const src of sources) {
    if (!src) continue;
    if ('severity' in src && src.severity !== undefined) { hasSev = true; rawSev = src.severity; }
    if ('component' in src && src.component !== undefined) { hasComp = true; rawComp = src.component; }
    if ('environment' in src && src.environment !== undefined) { hasEnv = true; rawEnv = src.environment; }
    if ('discipline' in src && src.discipline !== undefined) { hasDisc = true; rawDisc = src.discipline; }
  }

  if (!baseData && !hasSev && !hasComp && !hasEnv && !hasDisc) return undefined;
  const out: Record<string, unknown> = { ...(baseData ?? {}) };

  if (hasSev) {
    if (rawSev === null || (typeof rawSev === 'string' && rawSev.trim() === '')) {
      if (opts.allowNull) out.severity = null;
      else delete out.severity;
    } else if (typeof rawSev !== 'string') {
      throw new InvalidToolArgs(tr('Поле "severity" должно быть строкой: {v0}', { v0: TASK_SEVERITIES.join(', ') }));
    } else {
      const normalized = normalizeTaskSeverity(rawSev);
      if (!normalized) {
        throw new InvalidToolArgs(tr('Поле "severity" должно быть одним из: {v0}', { v0: TASK_SEVERITIES.join(', ') }));
      }
      out.severity = normalized;
    }
  }

  if (hasComp) {
    if (rawComp === null || (typeof rawComp === 'string' && rawComp.trim() === '')) {
      if (opts.allowNull) out.component = null;
      else delete out.component;
    } else if (typeof rawComp !== 'string') {
      throw new InvalidToolArgs('Поле "component" должно быть строкой');
    } else {
      const normalized = normalizeTaskComponent(rawComp);
      if (normalized) out.component = normalized;
      else if (opts.allowNull) out.component = null;
      else delete out.component;
    }
  }

  if (hasEnv) {
    if (rawEnv === null || (typeof rawEnv === 'string' && rawEnv.trim() === '')) {
      if (opts.allowNull) out.environment = null;
      else delete out.environment;
    } else if (typeof rawEnv !== 'string') {
      throw new InvalidToolArgs('Поле "environment" должно быть строкой');
    } else {
      const normalized = normalizeTaskEnvironment(rawEnv);
      if (normalized) out.environment = normalized;
      else if (opts.allowNull) out.environment = null;
      else delete out.environment;
    }
  }

  if (hasDisc) {
    if (rawDisc === null || (typeof rawDisc === 'string' && rawDisc.trim() === '')) {
      if (opts.allowNull) out.discipline = null;
      else delete out.discipline;
    } else {
      const normalized = normalizeTaskDiscipline(rawDisc);
      if (!normalized) {
        throw new InvalidToolArgs(tr('Поле "discipline" должно быть одним из: {v0}', { v0: TASK_DISCIPLINES.join(', ') }));
      }
      out.discipline = normalized;
    }
  }

  return out;
}

/** Проверка редактирования одной записи до любой побочной операции MCP. */
async function requireEditableRecord(recordId: number, viewer: Viewer) {
  const record = await getRecord(recordId, viewer);
  if (!record) throw NOT_FOUND('Запись');
  if (!(await can(record.objectTypeKey, viewer.role, 'edit'))) {
    throw FORBIDDEN('Недостаточно прав: редактирование записей этого типа запрещено');
  }
  if (await isRecordAuditor(recordId, viewer.userId)) {
    throw FORBIDDEN('Роль «наблюдатель» на этой записи — доступно только чтение');
  }
  return record;
}

// ─── Инструменты ─────────────────────────────────────────────────────────────

export const tools: McpTool[] = [
  {
    name: 'list_object_types',
    description: 'Список типов объектов (сущностей) аккаунта: ключ, название и базовый тип. Используй ключ (key) для остальных инструментов.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, _viewer) => listObjectTypes(),
  },
  listRecordsTool,
  {
    name: 'get_record',
    description: 'Получить одну запись по id со всеми полями, лентой действий и исполнителями (с учётом прав видимости).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'integer', minimum: 1, description: 'id записи' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const id = requireId(obj, 'id');
      const rec = await getRecord(id, viewer);
      if (!rec) throw NOT_FOUND('Запись');
      return rec;
    },
  },
  {
    name: 'search_records',
    description: 'Сквозной поиск по записям (заголовок, значения полей, лента) с учётом прав видимости. Возвращает страницу совпадений (data) с типом/статусом/релевантностью и meta.total для догрузки.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Поисковый запрос' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_LIMIT, description: 'Размер страницы (по умолчанию 30)' },
        page: { type: 'integer', minimum: 1, description: 'Номер страницы (по умолчанию 1)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const query = requireString(obj, 'query');
      const limit = optionalLimit(obj, 'limit', 30, MAX_LIST_LIMIT);
      const page = obj.page != null ? optionalLimit(obj, 'page', 1, Number.MAX_SAFE_INTEGER) : 1;
      return searchRecords(query, viewer, { page, limit });
    },
  },
  {
    name: 'my_tasks',
    description:
      'Мои задачи (где текущий пользователь — исполнитель) по сроку: overdue — просроченные (открытые, срок раньше сегодняшнего дня), ' +
      'today — со сроком сегодня, week — на ближайшие 7 дней, open — все открытые. ' +
      'Для вопросов «какие мои задачи просрочены / на сегодня / в работе» — этот инструмент, а не полнотекстовый search_records. ' +
      'Возвращает rule (что отобрано), total и data (id, title, statusName, dueAt — ISO в UTC, dueAtLocal — тот же срок ' +
      '«ДД.ММ.ГГГГ ЧЧ:ММ» в поясе пользователя, его и называй человеку; projectName), ближайший срок первым.',
    inputSchema: {
      type: 'object',
      properties: {
        due: { type: 'string', enum: [...MY_TASKS_DUE], description: 'Какие задачи: overdue | today | week | open' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_LIMIT, description: `Максимум задач (по умолчанию ${DEFAULT_LIST_LIMIT})` },
      },
      required: ['due'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const due = requireString(obj, 'due');
      if (!(MY_TASKS_DUE as readonly string[]).includes(due)) {
        throw new InvalidToolArgs(tr('Поле "due" — одно из: {v0}', { v0: MY_TASKS_DUE.join(', ') }));
      }
      const limit = optionalLimit(obj, 'limit', DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
      return listMyTasks(viewer, { due: due as MyTasksDue, limit });
    },
  },
  {
    name: 'create_record',
    description:
      'Создать запись заданного типа (objectTypeKey) с заголовком (title) и опциональными значениями полей (data). ' +
      'Оформление обязательно: data.priority (1 срочно, 2 обычный, 3 потом), data.tags (зона и вид), dueAt и assigneeIds, ' +
      'а для задач разработки — severity (P0–P3), component, environment и discipline (направление работы) (верхнеуровнево или внутри data); ' +
      'описание — отдельным вызовом set_page. Для багов обязательны шаги воспроизведения (data.steps / «Шаги») ' +
      'и ожидаемый результат (data.expected / «Ожидаемый результат»), иначе создание отклоняется. ' +
      'Для задач templateId — номер доступного шаблона, bug, spec или retro. Укажите dueAt и assigneeIds. ' +
      'Для bug обязательны data.steps и data.expected, также доступны data.actual и data.evidence. ' +
      'Ответ содержит formattingTodo со списком незаполненного. ' +
      'Требует право на создание записей этого типа.',
    inputSchema: {
      type: 'object',
      properties: {
        objectTypeKey: { type: 'string', description: 'Ключ типа объекта' },
        title: { type: 'string', description: 'Заголовок записи' },
        data: { type: 'object', description: 'Значения кастомных полей (по ключам полей типа)' },
        templateId: {
          oneOf: [{ type: 'integer', minimum: 1 }, { type: 'string', enum: taskPresetSchema.options }],
          description: 'Шаблон задачи. Для проектного шаблона нужен projectId того же проекта.',
        },
        ...CREATE_TASK_META_SCHEMA,
        // Без этих двух нельзя создать задачу: домен требует исполнителя и срок,
        // а схема с additionalProperties:false отвергала их — агент упирался в
        // «У задачи должен быть исполнитель» и не мог завести ничего.
        assigneeIds: {
          type: 'array', items: { type: 'integer' },
          description: 'Исполнители (id пользователей). Для задачи обязателен хотя бы один',
        },
        dueAt: {
          type: 'string',
          description: 'Срок, ISO-8601. Для задачи обязателен, кроме задач «Разработки» (data._dev): '
            + 'их срок ставит place_on_board — конец спринта доски',
        },
        startAt: { type: 'string', description: 'Начало, ISO-8601' },
        statusKey: { type: 'string', description: 'Стартовый статус (см. тип объекта)' },
        projectId: { type: 'integer', description: 'Проект, к которому относится запись' },
        parentId: { type: 'integer', description: 'Родительская запись (подзадача)' },
        projectVisibility: PROJECT_VISIBILITY_SCHEMA,
      },
      required: ['objectTypeKey', 'title'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const objectTypeKey = requireString(obj, 'objectTypeKey');
      const title = requireString(obj, 'title');
      const rawData = optionalRecord(obj, 'data');
      const data = mergeTaskMetaIntoData(rawData, [rawData, obj], { allowNull: false }) ?? {};
      // Серверная валидация багов (Milestone #25, #322): баг без шагов и
      // ожидаемого результата отклоняем до записи в базу; обычные задачи не затрагиваются.
      const bugCheck = validateBugCreation({ objectTypeKey, data });
      if (!bugCheck.ok) {
        throw new InvalidToolArgs(bugCheck.message);
      }
      // Детальные права: создание записей этого типа (как POST /api/records).
      if (!(await can(objectTypeKey, viewer.role, 'create'))) {
        throw FORBIDDEN('Недостаточно прав: создание записей этого типа запрещено');
      }
      // Остальные поля отдаём общей схеме записи — она же валидирует типы.
      const input = recordCreateSchema.parse({
        objectTypeKey, title, data,
        ...(obj.assigneeIds !== undefined ? { assigneeIds: obj.assigneeIds } : {}),
        ...(obj.dueAt !== undefined ? { dueAt: obj.dueAt } : {}),
        ...(obj.startAt !== undefined ? { startAt: obj.startAt } : {}),
        ...(obj.statusKey !== undefined ? { statusKey: obj.statusKey } : {}),
        ...(obj.projectId !== undefined ? { projectId: obj.projectId } : {}),
        ...(obj.parentId !== undefined ? { parentId: obj.parentId } : {}),
        ...(obj.projectVisibility !== undefined ? { projectVisibility: obj.projectVisibility } : {}),
      });
      let record = input;
      if (obj.templateId !== undefined) {
        const template = taskTemplateIdSchema.safeParse(obj.templateId);
        if (!template.success || objectTypeKey !== 'task') {
          throw new InvalidToolArgs('Укажите номер шаблона задачи или bug, spec, retro');
        }
        const { prepareTaskTemplate } = await import('../task-templates.js');
        record = (await prepareTaskTemplate(viewer, template.data, input)).record;
        const preparedBug = validateBugCreation(record);
        if (!preparedBug.ok) throw new InvalidToolArgs(preparedBug.message);
      }
      const created = await createRecord(record, viewer.userId);
      // Что осталось незаполненным — возвращаем прямо в ответе. Отказывать в
      // создании нельзя (в «Разработке» задачу заводят одним названием
      // намеренно), а молчать — значит снова получить карточку с одним
      // заголовком: агент не узнает об упущении до разбора с человеком.
      const todo = formattingTodo({
        objectTypeKey,
        dueAt: obj.dueAt,
        assigneeIds: obj.assigneeIds,
        data: record.data,
        hasPage: false, // страница при создании всегда пуста — её пишет set_page
      });
      return todo.length ? { ...created, formattingTodo: todo } : created;
    },
  },
  {
    name: 'update_record',
    description:
      'Обновить запись по id частичным патчем: title, data (значения полей сливаются), '
      + 'severity (P0–P3), component, environment, discipline (верхнеуровнево, в patch или в patch.data), '
      + 'dueAt и startAt (срок и начало, ISO-8601; null снимает), projectId, parentId. '
      + 'У обычной задачи срок обязателен. Сумма сделки — patch.data.amount; её этап меняется через set_status. '
      + 'Исполнителей меняет set_assignees, статус — set_status, описание — set_page. '
      + 'Требует право на редактирование записей этого типа.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 1, description: 'id записи' },
        ...UPDATE_TASK_META_SCHEMA,
        patch: {
          type: 'object',
          description: 'Частичное обновление: { title?, data?, severity?, component?, environment?, discipline?, dueAt?, startAt?, projectId?, parentId? }',
          properties: {
            title: { type: 'string' },
            data: { type: 'object' },
            ...UPDATE_TASK_META_SCHEMA,
            // Срок правился только в интерфейсе: агент, назначая работу,
            // мог завести задачу со сроком, но не мог перенести его —
            // «распределить» задачу до конца у него не получалось.
            dueAt: { type: ['string', 'null'], description: 'Срок, ISO-8601; null — снять' },
            startAt: { type: ['string', 'null'], description: 'Начало, ISO-8601; null — снять' },
            projectId: { type: ['integer', 'null'], description: 'Проект записи; null — отвязать' },
            parentId: { type: ['integer', 'null'], description: 'Родительская запись; null — отвязать' },
            projectVisibility: PROJECT_VISIBILITY_SCHEMA,
          },
          additionalProperties: false,
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const id = requireId(obj, 'id');
      const patchRaw = optionalRecord(obj, 'patch');
      const hasTopLevelMeta = 'severity' in obj || 'component' in obj || 'environment' in obj || 'discipline' in obj;
      if (!patchRaw && !hasTopLevelMeta) {
        throw new InvalidToolArgs('Поле "patch" обязательно и должно быть объектом');
      }
      const patchDataRaw = patchRaw ? optionalRecord(patchRaw, 'data') : undefined;
      const mergedData = mergeTaskMetaIntoData(patchDataRaw, [patchDataRaw, patchRaw, obj], { allowNull: true });
      const { severity: _s, component: _c, environment: _e, discipline: _di, data: _d, ...restPatch } = patchRaw ?? {};
      const patchInput: Record<string, unknown> = {
        ...restPatch,
        ...(mergedData !== undefined ? { data: mergedData } : {}),
      };
      await requireEditableRecord(id, viewer);
      const patch = recordUpdateSchema.parse(patchInput);
      await updateRecordWithoutResult(id, patch, viewer.userId);
      return getRecord(id, viewer);
    },
  },
  {
    // Описание записи живёт отдельной страницей (record_pages), и до появления
    // этого инструмента агент не мог его заполнить вовсе: create_record и
    // update_record принимают только title и data. Отсюда задачи с одним
    // заголовком — правила оформления были невыполнимы, а не проигнорированы.
    name: 'set_page',
    description:
      'Записать описание записи (страницу карточки). HTML по структуре правил оформления: ' +
      'Зона/важность/вид, затем разделы Шаги, Ожидалось, Фактически, Улики и строка Источник. ' +
      'Заменяет описание целиком; разметка очищается сервером. Требует право на редактирование записей этого типа.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        content: { type: 'string', description: 'HTML описания' },
      },
      required: ['recordId', 'content'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const content = requireString(obj, 'content');
      await requireEditableRecord(recordId, viewer);
      // Описание — правка задачи: то же правило, что у PUT /api/records/:id/page.
      await assertMayChangeTask(recordId, viewer.userId);
      return saveRecordPage(recordId, content, viewer.userId);
    },
  },
  {
    name: 'add_comment',
    description: 'Добавить комментарий в ленту записи (recordId). Поддерживает @упоминания пользователей по логину.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        text: { type: 'string', description: 'Текст комментария' },
      },
      required: ['recordId', 'text'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const text = requireString(obj, 'text');
      await requireEditableRecord(recordId, viewer);
      const rec = await addComment(recordId, text, viewer.userId, { viewer });
      if (!rec) throw NOT_FOUND('Запись');
      // Ответил — значит, разбор закончен: убираем «разбирается». Только свой
      // признак: два агента на одной записи не должны гасить друг друга.
      await pool.query(
        `UPDATE records SET data = data - '_agentWorking'
          WHERE id = $1 AND data->'_agentWorking'->>'userId' = $2`,
        [recordId, String(viewer.userId)]
      );
      return rec;
    },
  },
  {
    // Точка входа агента в работу: человек пишет «@claude-dev разберись» —
    // агент видит поручение здесь. Отдаём непрочитанные упоминания, потому
    // что прочитанное он уже взял: повторно браться за то же не нужно.
    name: 'list_mentions',
    description:
      'Поручения текущего агента: непрочитанные @упоминания его логина в комментариях. '
      + 'Возвращает id записи, её название и статус, текст комментария и того, кто написал. '
      + 'После того как поручение взято в работу, отметьте его take_in_work — иначе оно вернётся снова.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Сколько вернуть (по умолчанию 20)' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const limit = Math.min(Math.max(Number(obj.limit ?? 20) || 20, 1), 50);
      const acc = await accountId();
      const params: unknown[] = [acc, viewer.userId, limit];
      const scope = recordReadScopeSql(viewer, params);
      const rows = (await pool.query(
        `SELECT n.id, n.record_id AS "recordId", n.created_at AS "createdAt",
                r.title, s.key AS "statusKey", s.name AS "statusName",
                a.text AS comment,
                btrim(coalesce(u.name,'') || ' ' || coalesce(u.surname,'')) AS "fromName",
                u.login AS "fromLogin"
           FROM notifications n
           JOIN records r ON r.id = n.record_id
           LEFT JOIN statuses s ON s.id = r.status_id
           LEFT JOIN LATERAL (
             SELECT ra.text, ra.author_id
               FROM record_actions ra
              WHERE ra.record_id = n.record_id AND ra.created_at <= n.created_at
                AND ra.is_deleted = false
                ${viewer.isStaff === false ? 'AND NOT ra.is_hidden' : ''}
              ORDER BY ra.created_at DESC LIMIT 1
           ) a ON TRUE
           LEFT JOIN users u ON u.id = a.author_id
          WHERE n.account_id = $1 AND n.user_id = $2
            AND n.type = 'mention' AND n.read_at IS NULL
            ${scope}
          ORDER BY n.id DESC
          LIMIT $3`,
        params
      )).rows;
      return { mentions: rows, count: rows.length };
    },
  },
  {
    // Ответ «взял в работу» — не вежливость, а признак того, что поручение
    // подхвачено: человек видит это в ленте, а поручение больше не возвращается.
    name: 'take_in_work',
    description:
      'Взять поручение в работу: пишет в ленту записи, что агент приступил, переводит задачу в работу '
      + 'и гасит упоминание, чтобы оно не пришло повторно. Вызывать сразу после list_mentions, до разбора.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи из list_mentions' },
        note: { type: 'string', description: 'Что именно взято в работу (одна фраза)' },
      },
      required: ['recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const note = typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : 'Разбираюсь.';
      await requireEditableRecord(recordId, viewer);
      await addComment(recordId, `Взял в работу. ${note}`, viewer.userId, { viewer });
      // Статус двигаем мягко: если запись уже дальше по процессу, не откатываем.
      const cur = (await pool.query(
        `SELECT s.key FROM records r LEFT JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`,
        [recordId]
      )).rows[0]?.key as string | undefined;
      let statusTo: string | null = null;
      if (cur === 'new' || cur == null) {
        try {
          // Чужое обращение агент в работу не переводит (helpdesk/rights.ts, GitLab #91).
          await assertMayHandleTicket(recordId, { userId: viewer.userId, role: viewer.role });
          await setStatus(recordId, 'in_progress', viewer.userId);
          statusTo = 'in_progress';
        } catch { /* переход запрещён графом статусов или обращение ведёт другой — комментарий важнее */ }
      }
      const acc = await accountId();
      await pool.query(
        `UPDATE notifications SET read_at = now()
          WHERE account_id = $1 AND user_id = $2 AND record_id = $3
            AND type = 'mention' AND read_at IS NULL`,
        [acc, viewer.userId, recordId]
      );
      // Признак «агент разбирается» — чтобы человек в карточке видел, что его
      // услышали, и не гадал, работает ли кто-то. Снимается первым же ответом
      // агента (см. add_comment). Пишем прямо в data: обычное обновление записи
      // требует исполнителя и срок, а это служебная отметка, а не правка задачи.
      await pool.query(
        `UPDATE records
            SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{_agentWorking}', $3::jsonb, true)
          WHERE id = $1 AND account_id = $2`,
        [recordId, acc, JSON.stringify({ userId: viewer.userId, since: new Date().toISOString() })]
      );
      return { ok: true, recordId, statusTo };
    },
  },
  {
    // Час работы агента стоит денег, как и час человека: без этой записи в
    // задаче видно только время людей, и посчитать, во что обошлась работа,
    // нельзя. Агент пишет своё время сам — за него это сделать некому.
    name: 'log_time',
    description:
      'Записать затраченное на задачу время (в минутах) от своего имени. '
      + 'Вызывать по окончании работы над записью, рядом с итоговым комментарием. '
      + 'spentOn — день в виде ГГГГ-ММ-ДД, если время засчитывается задним числом.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        minutes: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_MINUTES,
          description: `Сколько минут потрачено (1…${MAX_MINUTES})`,
        },
        note: { type: 'string', description: 'За что именно (одна фраза)' },
        spentOn: { type: 'string', description: 'День, за который засчитать: ГГГГ-ММ-ДД' },
      },
      required: ['recordId', 'minutes'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const minutes = requireMinutes(obj, 'minutes');
      const note = optionalString(obj, 'note');
      const spentOn = optionalString(obj, 'spentOn');
      if (spentOn !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(spentOn)) {
        throw new InvalidToolArgs('Поле "spentOn" должно быть датой вида ГГГГ-ММ-ДД');
      }
      // Учёт времени — часть работы над записью, право то же, что у комментария.
      await requireEditableRecord(recordId, viewer);
      // Только своё время: писать часы за человека агент не вправе — подпись в
      // отчёте должна означать, что работу сделал именно тот, кто указан.
      return addTimeEntry(recordId, viewer.userId, minutes, note, { spentOn, actorId: viewer.userId });
    },
  },
  {
    // Токены — вторая половина цены работы агента: минуты показывают, сколько
    // это заняло, токены — во что обошлось. Без них сравнить два подхода к
    // одной задаче нечем, а посчитать за агента этот расход некому.
    name: 'log_tokens',
    description:
      'Записать расход токенов на задачу от своего имени. Вызывать по окончании '
      + 'работы над записью, рядом с log_time и итоговым комментарием. '
      + 'model — название модели, note — за что именно (одна фраза).',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        tokensIn: { type: 'integer', minimum: 0, maximum: MAX_TOKENS_PER_ENTRY, description: 'Токенов на вход' },
        tokensOut: { type: 'integer', minimum: 0, maximum: MAX_TOKENS_PER_ENTRY, description: 'Токенов на выход' },
        tokensCached: {
          type: 'integer', minimum: 0, maximum: MAX_CACHED_PER_ENTRY,
          description: 'Токенов прочитано из кэша (в агентской работе это почти весь вход)',
        },
        model: { type: 'string', description: 'Модель, например claude-opus-5' },
        note: { type: 'string', description: 'За что именно (одна фраза)' },
      },
      required: ['recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      await requireEditableRecord(recordId, viewer);
      // Только свой расход: подпись в отчёте должна означать, что работал тот,
      // кто указан, — иначе цена работы теряет смысл.
      return logTokens({
        recordId,
        agentId: viewer.userId,
        tokensIn: obj.tokensIn,
        tokensOut: obj.tokensOut,
        tokensCached: obj.tokensCached,
        model: obj.model,
        note: obj.note,
      });
    },
  },
  {
    // Ссылка на код должна быть в самой задаче и кликаться. Вебхук приносит её
    // сам, но правка бывает и в другом репозитории — тогда её кладёт агент.
    name: 'link_commit',
    description:
      'Приложить к записи коммит (GitLab/GitHub). Вызывать, когда правка '
      + 'сделана в репозитории, за которым не следит вебхук, или когда нужно связать '
      + 'задачу с уже готовым коммитом. Хранится полный хеш и репозиторий, ссылка '
      + 'строится из настройки репозитория. Без url — sha в основном репозитории. '
      + 'Тот же коммит (короткий или полный хеш) обновляет строку, а не дублирует.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        url: { type: 'string', description: 'Адрес коммита: https://…/-/commit/<хеш>' },
        sha: { type: 'string', description: 'Хеш коммита (лучше полный); без url — в основном репозитории' },
        title: { type: 'string', description: 'Заголовок коммита' },
      },
      required: ['recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      await requireEditableRecord(recordId, viewer);
      return attachCommit({
        recordId,
        url: typeof obj.url === 'string' ? obj.url : undefined,
        sha: obj.sha,
        title: obj.title,
        actorId: viewer.userId,
      });
    },
  },
  {
    name: 'set_status',
    description:
      'Сменить статус записи (recordId) на statusKey, в том числе этап сделки. Соблюдает граф переходов статусов. '
      + 'При dry_run=true проверяет права, существование целевого статуса и открытые подзадачи без изменения записи. '
      + 'Требует право на редактирование записей этого типа.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        statusKey: { type: 'string', description: 'Ключ целевого статуса' },
        closeChildren: {
          type: 'boolean',
          description: 'Согласие закрыть открытые подзадачи вместе с записью. Без него закрытие записи с открытыми подзадачами — ошибка со списком подзадач',
        },
        dry_run: {
          type: 'boolean',
          description: 'true — проверить переход и открытые подзадачи без смены статуса (по умолчанию false)',
        },
        returnReason: {
          type: 'string',
          enum: [...TASK_RETURN_REASON_KEYS],
          description: 'Причина возврата чужой задачи с проверки или из закрытых (#404)',
        },
        returnNote: {
          type: 'string',
          description: 'Пояснение к возврату (обязательно при returnReason="other")',
        },
      },
      required: ['recordId', 'statusKey'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const statusKey = requireString(obj, 'statusKey');
      const closeChildren = optionalBoolean(obj, 'closeChildren');
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;
      const rawReason = optionalString(obj, 'returnReason');
      if (rawReason !== undefined && !isTaskReturnReason(rawReason)) {
        throw new InvalidToolArgs(tr('Поле "returnReason" — одно из: {v0}', { v0: TASK_RETURN_REASON_KEYS.join(', ') }));
      }
      const returnNote = optionalString(obj, 'returnNote');
      const record = await requireEditableRecord(recordId, viewer);
      await assertMayChangeTask(recordId, viewer.userId);
      await assertMayHandleTicket(recordId, { userId: viewer.userId, role: viewer.role });
      if (dryRun) {
        return previewSetStatus({ recordId, objectTypeKey: record.objectTypeKey, currentStatus: record.statusKey, statusKey, closeChildren: closeChildren ?? false, viewer });
      }
      await setStatusClosingChildren(recordId, statusKey, viewer, {
        closeChildren,
        returnReason: rawReason,
        returnNote,
      });
      return getRecord(recordId, viewer);
    },
  },
  // Доски, размещение карточек и исполнители — в ./planning.ts: там своя
  // механика и свой набор проверок, а этот файл и без них близок к пределу.
  ...planningTools,
  ...recordQueryTools,
  ...contractTools,
  // Багрепорты «жучка»: список, ответ, закрытие — в ./bugs.ts.
  ...bugTools,
  // Журнал входов и посещений сотрудников (только администратору) — ./activity-tools.ts.
  ...activityTools,
  // Почта владельца ключа: ящики, папки, письма, массовые действия — ./mail-tools.ts;
  // правила сортировки — ./mail-rule-tools.ts.
  ...mailTools,
  ...mailRuleTools,
  // Волна 1 (Milestone #25): вики, связи записей, вложения, разбор входящих.
  ...wikiTools,
  ...linkTools,
  ...attachmentTools,
  ...inboxTools,
  // Разработка (Веха #31): бэклог, спринты, путь кода, релизы, отчёты и журнал действий (#452–#458).
  ...sprintTools,
  ...codePathTools,
  ...releaseTools,
  ...reportTools,
  ...actionLogTools,
];

const toolsByName: Map<string, McpTool> = new Map(tools.map((t) => [t.name, t]));

/** Найти инструмент по имени (для tools/call). null, если такого нет. */
export function findTool(name: string): McpTool | null {
  return toolsByName.get(name) ?? null;
}
