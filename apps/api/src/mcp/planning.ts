import { assertAssignableUsers, CAN_BE_ASSIGNEE_SQL } from '../assignee-validation.js';
// MCP-инструменты планирования: доски, размещение карточек и исполнители.
//
// Завести запись агент умел с самого начала, а разложить работу — нет: доска
// (`record_locations`) и исполнители (`record_assignees`) правились только из
// интерфейса под сессией человека. Поэтому задачи, заведённые агентом, висели
// вне доски, и переносил их либо человек мышью, либо тот, у кого есть доступ к
// базе боевого сервера, — то есть работа агента всегда упиралась в человека.
//
// SQL здесь не дублируется: вся механика досок живёт в ../dev/boards.ts, а
// исполнители — в ../records.ts. Точечные запросы ниже только резолвят
// существование доски и читают справочник людей.

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import {
  getRecord, recordVisibleTo, addAssignee, removeAssignee, assertMayChangeTask, assertMayRemoveMembers, type Viewer,
} from '../records.js';
import { isTaskReturnReason, TASK_RETURN_REASON_KEYS, t } from '@avateam/shared';
import { can } from '../permissions.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { displayNameSql } from '../user-name.js';
import { escapeLike } from '../sql-like.js';
import {
  listBoards, boardCards, moveRecord, removeCard, assertBoardAccess, assertColumnAccess, createBoard,
} from '../dev/boards.js';
import {
  asObject, requireId, requireString, optionalBoolean, optionalId, optionalIdList, optionalNumber, optionalString,
  optionalLimit, InvalidToolArgs, NOT_FOUND, FORBIDDEN, type McpTool,
} from './args.js';

const DEFAULT_USER_LIMIT = 100;
/** Те же пределы, что у формы доски (boardSchema в server.ts). */
const BOARD_NAME_MAX = 200;
const BOARD_GOAL_MAX = 2000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function optionalDay(obj: Record<string, unknown>, field: string): string | undefined {
  const raw = optionalString(obj, field);
  if (raw !== undefined && !ISO_DAY.test(raw)) throw new InvalidToolArgs(t('Поле "{v0}" — дата ГГГГ-ММ-ДД', { v0: field }));
  return raw;
}
const MAX_USER_LIMIT = 200;

/** Куда встаёт карточка в колонке, если ранг не задан явно. */
type Position = 'top' | 'bottom';

/**
 * Право менять запись через доску.
 *
 * Две проверки, а не одна: видимость (доска не должна становиться обходным
 * путём к чужим задачам — так же, как в POST /api/boards/move) и детальное
 * право на редактирование типа (как в остальных инструментах MCP).
 */
async function assertMayArrange(recordId: number, viewer: Viewer): Promise<string> {
  const rec = await getRecord(recordId, viewer);
  if (!rec) throw NOT_FOUND('Запись');
  const typeKey = rec.objectTypeKey;
  if (typeKey && !(await can(typeKey, viewer.role, 'edit'))) {
    throw FORBIDDEN('Недостаточно прав: редактирование записей этого типа запрещено');
  }
  await assertMayChangeTask(recordId, viewer.userId);
  return typeKey;
}

/**
 * Ранг карточки в колонке.
 *
 * По умолчанию карточка встаёт в КОНЕЦ колонки: агент раскладывает задачи
 * пачкой, и порядок вызовов — это и есть желаемый порядок в колонке. Класть
 * каждую следующую наверх значило бы перевернуть список задом наперёд.
 */
async function rankFor(columnId: number, position: Position): Promise<number> {
  const row = (await pool.query(
    `SELECT COALESCE(MIN(sort_rank), 0) AS "minRank", COALESCE(MAX(sort_rank), 0) AS "maxRank"
       FROM record_locations WHERE column_id = $1`,
    [columnId]
  )).rows[0] as { minRank: number; maxRank: number } | undefined;
  return position === 'top' ? Number(row?.minRank ?? 0) - 1 : Number(row?.maxRank ?? 0) + 1;
}

function parsePosition(obj: Record<string, unknown>): Position {
  const raw = optionalString(obj, 'position');
  if (raw === undefined) return 'bottom';
  if (raw !== 'top' && raw !== 'bottom') {
    throw new InvalidToolArgs('Поле "position" должно быть "top" или "bottom"');
  }
  return raw;
}

export const planningTools: McpTool[] = [
  {
    // Месячная доска проекта («октябрь 2026») заводилась только из интерфейса
    // сессией человека — и работа агента опять упиралась в человека.
    name: 'create_board',
    description:
      'Завести доску в разделе «Разработка» (например, месячную доску проекта «октябрь 2026»). '
      + 'Колонки стандартные: Бэклог, В работе, На проверке, Готово. Права — как у кнопки в интерфейсе: '
      + 'заводит администратор или создатель проекта, доску без проекта — только администратор; '
      + 'в закрытый проект — только тот, у кого есть к нему доступ. Возвращает доску с колонками '
      + '(columnId для place_on_board).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: BOARD_NAME_MAX, description: 'Название доски' },
        projectId: { type: 'integer', minimum: 1, description: 'Проект (см. list_boards → projectId)' },
        goal: { type: 'string', maxLength: BOARD_GOAL_MAX, description: 'Цель доски' },
        startsOn: { type: 'string', description: 'Начало, ГГГГ-ММ-ДД' },
        endsOn: { type: 'string', description: 'Окончание, ГГГГ-ММ-ДД' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const name = requireString(obj, 'name');
      if (name.length > BOARD_NAME_MAX) throw new InvalidToolArgs(t('Название доски длиннее {v0} символов', { v0: BOARD_NAME_MAX }));
      const goal = optionalString(obj, 'goal')?.trim();
      if (goal && goal.length > BOARD_GOAL_MAX) throw new InvalidToolArgs(t('Цель доски длиннее {v0} символов', { v0: BOARD_GOAL_MAX }));
      const startsOn = optionalDay(obj, 'startsOn');
      const endsOn = optionalDay(obj, 'endsOn');
      if (startsOn && endsOn && endsOn < startsOn) throw new InvalidToolArgs('Окончание доски раньше начала');
      const board = await createBoard({
        name, projectId: optionalId(obj, 'projectId') ?? null, goal: goal || null,
        startsOn: startsOn ?? null, endsOn: endsOn ?? null,
      }, viewer.userId, viewer);
      return { board };
    },
  },
  {
    name: 'list_boards',
    description:
      'Доски раздела «Разработка» с их колонками: id доски, название, проект и колонки '
      + '(id, название, стадия, проекция статуса). Отсюда берётся columnId для place_on_board. '
      // Аудит QA сложил cardCount по доскам как «все карточки» и получил 554
      // вместо 4942 (жучок №135): смысл счётчиков говорим прямо.
      + 'cardCount — незакрытых задач по статусу (остаток работы), totalCount — всех карточек доски. '
      + 'Опционально ограничивается проектом (projectId).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', minimum: 1, description: 'Показать только доски этого проекта' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const projectId = optionalId(obj, 'projectId');
      // Агент распределяет работу команды: ему нужна вся доска (аудит
      // 16.10.2026). Срез не задаём — у досок умолчание одно на сервер, экран и
      // MCP (boardTaskScopeDefault, GitLab #148): сотруднику — все задачи
      // доски, ключу клиентской учётки — его задачи, а не 403.
      const boards = await listBoards(projectId ?? null, viewer);
      return { boards, count: boards.length };
    },
  },
  {
    name: 'board_cards',
    description:
      'Карточки доски по колонкам: что где лежит, с исполнителями, сроком, приоритетом и '
      + 'статусом. Нужен, чтобы распределять работу, видя текущее состояние доски, а не вслепую.',
    inputSchema: {
      type: 'object',
      properties: { boardId: { type: 'integer', minimum: 1, description: 'id доски (см. list_boards)' } },
      required: ['boardId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      await assertBoardAccess(boardId, viewer);
      // Умолчание досок, как у list_boards выше (GitLab #148).
      const cards = await boardCards(boardId, viewer);
      return { boardId, cards, count: cards.length };
    },
  },
  {
    name: 'place_on_board',
    description:
      'Положить запись на доску в колонку или передвинуть её между колонками. '
      + 'columnId берётся из list_boards. position: "bottom" (по умолчанию, в конец колонки) '
      + 'или "top"; rank задаёт точное место, если нужно встать между карточками. '
      + 'Перенос в первичном размещении меняет статус записи по проекции колонки — '
      + 'ответ говорит об этом полем statusChanged. Закрытую задачу (выполненную, отменённую) постановка '
      + 'на новую для неё доску в колонку с другим статусом НЕ переоткрывает: ответ — ошибка с колонкой её '
      + 'статуса; положите туда или передайте reopen: true, если задачу действительно возвращают в работу. '
      + 'Если у доски есть дата окончания спринта, при постановке '
      + 'на неё срок задачи становится концом спринта (когда он пуст или позже); ранний срок не меняется. '
      + 'Требует право на редактирование записей этого типа.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        columnId: { type: 'integer', minimum: 1, description: 'id колонки (см. list_boards)' },
        position: { type: 'string', enum: ['top', 'bottom'], description: 'Куда встать в колонке; по умолчанию bottom' },
        rank: { type: 'number', description: 'Точный порядковый вес вместо position' },
        reopen: {
          type: 'boolean',
          description: 'Согласие вернуть закрытую задачу в работу, если колонка сменит её статус. По умолчанию false',
        },
        closeChildren: {
          type: 'boolean',
          description: 'Согласие закрыть открытые подзадачи, если колонка завершит задачу. Без него — ошибка со списком подзадач',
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
      required: ['recordId', 'columnId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const columnId = requireId(obj, 'columnId');
      const position = parsePosition(obj);
      const rank = optionalNumber(obj, 'rank');
      // То же правило, что у кнопки «Добавить существующую задачу»: закрытая
      // задача не переоткрывается постановкой без явного согласия (№158).
      const reopen = optionalBoolean(obj, 'reopen');
      const closeChildren = optionalBoolean(obj, 'closeChildren');
      const rawReason = optionalString(obj, 'returnReason');
      if (rawReason !== undefined && !isTaskReturnReason(rawReason)) {
        throw new InvalidToolArgs(t('Поле "returnReason" — одно из: {v0}', { v0: TASK_RETURN_REASON_KEYS.join(', ') }));
      }
      const returnNote = optionalString(obj, 'returnNote');
      const typeKey = await assertMayArrange(recordId, viewer);
      // Первичное размещение может закрыть обращение сменой статуса (#91).
      if (typeKey === 'ticket') await assertMayHandleTicket(recordId, viewer);
      await assertColumnAccess(columnId, viewer);
      const effectiveRank = rank ?? (await rankFor(columnId, position));
      const moved = await moveRecord(recordId, columnId, viewer.userId, effectiveRank, undefined, viewer, {
        reopen, closeChildren, returnReason: rawReason, returnNote,
      });
      return { ok: true, recordId, columnId, rank: effectiveRank, statusChanged: moved.statusChanged };
    },
  },
  {
    name: 'remove_from_board',
    description:
      'Снять карточку с доски. Запись и её статус остаются: с доски уходит только размещение — '
      + 'так задача переезжает на другую доску (снять здесь, положить place_on_board там). '
      + 'Проект задачи не меняется; исключение — доска закрытого проекта у задачи без проекта: проект '
      + 'остаётся за ней, чтобы она не стала видна всем (ответ — keptProject, правка — в ленте записи).',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'integer', minimum: 1, description: 'id доски' },
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
      },
      required: ['boardId', 'recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const boardId = requireId(obj, 'boardId');
      const recordId = requireId(obj, 'recordId');
      await assertMayArrange(recordId, viewer);
      await assertBoardAccess(boardId, viewer);
      const result = await removeCard(boardId, recordId, viewer.userId, viewer);
      if (!result.removed) throw NOT_FOUND('Карточка на этой доске');
      return { ok: true, boardId, recordId, keptProject: result.keptProject };
    },
  },
  {
    name: 'list_users',
    description:
      'Сотрудники и агенты аккаунта: id, логин, подпись, роль и вид (человек или агент). '
      + 'Отсюда берутся id для set_assignees и для assigneeIds в create_record. '
      + 'query отбирает по логину или имени.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Отбор по логину или имени (подстрока)' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_USER_LIMIT, description: `Максимум записей (по умолчанию ${DEFAULT_USER_LIMIT})` },
      },
      additionalProperties: false,
    },
    handler: async (args, _viewer) => {
      const obj = asObject(args ?? {});
      const query = (optionalString(obj, 'query') ?? '').trim();
      const limit = optionalLimit(obj, 'limit', DEFAULT_USER_LIMIT, MAX_USER_LIMIT);
      const acc = await accountId();
      // Только то, что нужно для назначения: почта, настройки агента и прочее
      // содержимое карточки пользователя внешнему клиенту здесь ни к чему.
      const rows = (await pool.query(
        `SELECT u.id, u.login, ${displayNameSql('u')} AS name, u.role, u.kind, u.status
           FROM users u
          WHERE u.account_id = $1 AND u.type = 'user' AND ${CAN_BE_ASSIGNEE_SQL}
            AND ($2 = '' OR u.login ILIKE '%' || $2 || '%'
                 OR ${displayNameSql('u')} ILIKE '%' || $2 || '%')
          ORDER BY u.login
          LIMIT $3`,
        // % и _ — буквально: «_» не должен находить всех (жучок №186).
        [acc, escapeLike(query), limit]
      )).rows;
      return { users: rows, count: rows.length };
    },
  },
  {
    name: 'set_assignees',
    description:
      'Назначить исполнителей записи: список userIds заменяет текущий целиком. '
      + 'Пустой список снимает всех — поэтому передавать его надо явно; у задачи вне «Разработки» '
      + 'последнего исполнителя снять нельзя, а снимать других может только постановщик или администратор. '
      + 'id людей берутся из list_users. Назначенный получает уведомление, '
      + 'смена пишется в ленту записи. Требует право на редактирование записей этого типа.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        userIds: {
          type: 'array', items: { type: 'integer', minimum: 1 },
          description: 'Итоговый список исполнителей; [] — снять всех',
        },
      },
      required: ['recordId', 'userIds'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const userIds = optionalIdList(obj, 'userIds');
      if (userIds === undefined) {
        throw new InvalidToolArgs('Поле "userIds" обязательно: пустой список снимает всех исполнителей');
      }
      if (!(await recordVisibleTo(recordId, viewer))) throw NOT_FOUND('Запись');
      await assertMayArrange(recordId, viewer);

      const acc = await accountId();
      const wanted = [...new Set(userIds)];

      const current = (await pool.query(
        `SELECT user_id AS "userId" FROM record_assignees WHERE record_id = $1 AND role = 'assignee'`,
        [recordId]
      )).rows.map((r) => Number((r as { userId: number }).userId));

      // Старое назначение можно сохранить. Статус и аккаунт проверяем у всего списка до записи.
      await assertAssignableUsers(acc, wanted, { current });
      const toAdd = wanted.filter((id) => !current.includes(id));
      const toRemove = current.filter((id) => !wanted.includes(id));
      // Итог проверяем до первой правки: иначе отказ на снятии (чужого может
      // снять только постановщик или админ, последнего исполнителя — никто)
      // оставил бы замену сделанной наполовину (жучок №229).
      if (toRemove.length) await assertMayRemoveMembers(pool, recordId, viewer.userId, toRemove, 'assignee', toAdd.length);
      for (const userId of toAdd) await addAssignee(recordId, userId, 'assignee', viewer.userId);
      for (const userId of toRemove) await removeAssignee(recordId, userId, 'assignee', viewer.userId);

      return { ok: true, recordId, assignees: wanted, added: toAdd, removed: toRemove };
    },
  },
  {
    name: 'get_dev_forecast',
    description:
      'Загрузка команды, недельная ёмкость и прогноз Монте-Карло (R5) по фактически закрытым задачам за 12 недель. '
      + 'Люди (humans) и ИИ-агенты (agents) разделены. При истории < 6 недель даты P50/P85 скрываются '
      + '(hasEnoughHistory=false). Задачи без статуса не участвуют. Возвращает также прогноз релиза '
      + '(гистограмму по неделям и шанс успеть к сроку) и расчёт «Что если добавить +N задач» '
      + 'со сдвигом дат и самым свободным сотрудником (recommendedAssignee).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', minimum: 1, description: 'Ограничить расчёт проектом' },
        boardId: { type: 'integer', minimum: 1, description: 'id доски спринта или релиза (см. list_boards)' },
        release: { type: 'string', maxLength: 200, description: 'Название релиза (альтернатива boardId)' },
        targetDate: { type: 'string', description: 'Плановая дата релиза ГГГГ-ММ-ДД (по умолчанию ends_on доски)' },
        additionalTasks: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Сколько новых задач смоделировать в блоке «Что если» (по умолчанию 1)',
        },
        targetUserId: { type: 'integer', minimum: 1, description: 'id сотрудника для оценки сдвига в «Что если»' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const projectId = optionalId(obj, 'projectId');
      const boardId = optionalId(obj, 'boardId');
      const release = optionalString(obj, 'release')?.trim();
      if (release && release.length > 200) {
        throw new InvalidToolArgs('Поле "release" не должно превышать 200 символов');
      }
      const targetDate = optionalDay(obj, 'targetDate');
      const additionalTasks = optionalLimit(obj, 'additionalTasks', 1, 200);
      const targetUserId = optionalId(obj, 'targetUserId');

      const { getWorkloadForecast, getReleaseForecast, simulateWhatIf } = await import('../dev/forecast-mc.js');
      const [workload, releaseForecast, whatIf] = await Promise.all([
        getWorkloadForecast({ projectId, boardId }, viewer),
        getReleaseForecast({ boardId, release: release || undefined, projectId, targetDate }, viewer),
        simulateWhatIf({ additionalTasks, targetUserId, boardId, projectId }, viewer),
      ]);
      return { workload, releaseForecast, whatIf };
    },
  },
];
