// Отчёты модуля разработки: разработчику, руководителю проекта, руководству.
//
// Три роли смотрят на одни и те же карточки с разными вопросами: «что на мне
// и что горит», «здоров ли спринт», «сколько команда стабильно вывозит».
// Поэтому это три разных выборки, а не один отчёт с переключателем колонок.
import type pg from 'pg';
import {
  isMeetingSql, NO_REPORT_FILTER, reportSliceSql, type ReportBasis, type ReportFilter,
} from './report-slice.js';
import { tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { assertBoardAccess } from './boards.js';
import { hiddenProjectRecordIds } from './project-access.js';
import { overdueBefore } from '../overdue.js';
import { visibleDataSql } from '../permissions.js';
import { estimateSql } from './estimate-sql.js';

/**
 * Поле карточки (оценка, приоритет) с правами роли на поля: скрытое от
 * участника — NULL, в суммы не входит. Отчёты разработки читали data напрямую
 * (проверка путей утечки к жучкам №235–237).
 */
function fieldOf(viewer: Viewer, key: 'estimate' | 'priority'): string {
  return visibleDataSql(viewer.role, 'r.object_type_id', key, `r.data->>'${key}'`);
}

/*
 * Видимость закрытых проектов — списком, заранее, а не рекурсией в каждом запросе.
 *
 * Было (GitLab #141, замер на боевом 21.10.2026): «Руководству» считалось
 * 3,6 с у администратора и 8,4 с у участника, из них 3,3 с — JIT-компиляция.
 * Рекурсивный обход закрытых проектов (projectRecordScopeSql) планировщик
 * оценивал в 146 тыс. при нуле строк на деле, и оценка включала JIT; без JIT
 * тот же запрос шёл 0,3 с. Обход стоял в каждом запросе отчёта, а у метрик
 * потока и у «Руководителю» запросов по пять-шесть подряд. Тот же приём уже
 * спас входной экран документооборота (жучок №221): список скрытых записей
 * считается одним запросом и передаётся в recordReadScopeSql({ hiddenIds }).
 */
async function reportScope(viewer: Viewer): Promise<{ hiddenIds: readonly number[] }> {
  return { hiddenIds: await hiddenProjectRecordIds(viewer.userId) };
}

/*
 * Запрос отчёта — без JIT.
 *
 * Права участника — это подзапросы с рекурсией по проектам, и оценка
 * планировщика у них в сотни тысяч даже без закрытых проектов: порог
 * jit_above_cost (100 тыс.) пройден всегда. Компиляция у «Руководству»
 * участника заняла 0,43 из 0,58 с (боевой, 21.10.2026), а без неё запрос
 * шёл 0,12 с. Отчёт читает тысячи строк, а не миллионы — JIT ему не окупается.
 */
async function reportQuery(text: string, params: unknown[]): Promise<pg.QueryResult> {
  return tx(async (client) => {
    await client.query('SET LOCAL jit = off');
    return client.query(text, params);
  });
}

/** Сколько дней карточка может лежать в колонке, прежде чем это станет вопросом. */
const STALE_DAYS = 5;

export interface DeveloperCard {
  id: number;
  seq: number | null;
  title: string;
  boardId: number;
  boardName: string;
  columnName: string;
  stage: string;
  estimate: number | null;
  priority: number | null;
  dueAt: string | null;
}

export interface DeveloperReport {
  cards: DeveloperCard[];
  points: number;
  overdue: number;
  inProgress: number;
  closedLast30: number;
}

/**
 * Нагрузка разработчика: что на нём сейчас на незакрытых досках.
 *
 * Закрытые спринты не берём — там работа уже подведена под итог, и показывать
 * её как текущую нагрузку значит пугать человека тем, что он давно сдал.
 *
 * По той же причине не берём и завершённые карточки открытой доски: «Очков на
 * мне» складывало оценки вместе с выполненными, и число росло от того, что
 * человек закрывал задачи. Завершённость определяем как на доске — колонка
 * «Готово»/«Отменено» или неактивный статус самой записи.
 */
export async function developerReport(userId: number, viewer: Viewer): Promise<DeveloperReport> {
  const acc = await accountId();
  const params: unknown[] = [acc, userId];
  const scope = recordReadScopeSql(viewer, params, await reportScope(viewer));
  // Задача может стоять одновременно на рабочей доске и на доске релиза/вех:
  // выбираем одно главное размещение (рабочая доска приоритетнее вех, затем primary),
  // чтобы очки, просрочка и «в работе» считались по уникальным задачам (#782).
  const { rows } = await reportQuery(
    `WITH picked AS (
       SELECT DISTINCT ON (r.id)
              r.id, r.seq, r.title,
              b.id AS "boardId", b.name AS "boardName",
              c.name AS "columnName", c.stage,
              ${estimateSql(fieldOf(viewer, 'estimate'))} AS estimate,
              NULLIF(${fieldOf(viewer, 'priority')},'')::int AS priority,
              r.due_at AS "dueAt"
         FROM record_locations l
         JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         JOIN boards b ON b.id = l.board_id AND b.closed_at IS NULL AND b.archived_at IS NULL
         JOIN board_columns c ON c.id = l.column_id
         LEFT JOIN statuses st ON st.id = r.status_id
        WHERE l.account_id = $1
          AND COALESCE(st.active, TRUE)
          -- Наблюдатель задачу не тянет: «что на мне» — без неё (жучок №113).
          AND EXISTS (
            SELECT 1 FROM record_assignees ra
             WHERE ra.record_id = r.id AND ra.user_id = $2 AND ra.role <> 'auditor'
          )
          ${scope}
        ORDER BY r.id,
                 (b.kind <> 'milestones') DESC,
                 l.is_primary DESC,
                 (b.kind = 'sprint') DESC,
                 l.board_id ASC
     )
     SELECT *
       FROM picked
      WHERE stage NOT IN ('done', 'cancelled')
      ORDER BY "dueAt" NULLS LAST, id`,
    params
  );
  const cards = rows as DeveloperCard[];

  const closed = await reportQuery(
    `SELECT COUNT(DISTINCT a.record_id)::int AS n
       FROM record_actions a
       JOIN record_assignees ra ON ra.record_id = a.record_id AND ra.user_id = $2 AND ra.role <> 'auditor'
       JOIN board_columns c ON c.id = (a.payload->>'columnId')::bigint AND c.stage = 'done'
       JOIN records r ON r.id = a.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
      WHERE a.payload->>'kind' = 'column_move'
        AND a.created_at > now() - interval '30 days' ${scope}`,
    params
  );

  // Просрочено — день срока прошёл, как во всём приложении (overdue.ts).
  const before = (await overdueBefore()).getTime();
  return {
    cards,
    points: cards.reduce((a, c) => a + (c.estimate ?? 0), 0),
    overdue: cards.filter(
      (c) => c.stage !== 'done' && c.dueAt != null && new Date(c.dueAt).getTime() < before
    ).length,
    inProgress: cards.filter((c) => c.stage === 'active').length,
    closedLast30: Number(closed.rows[0]?.n ?? 0),
  };
}

/**
 * По каким задачам посчитан отчёт доски: сколько их в срезе, сколько на доске
 * всего и сколько среди них встреч (GitLab #361). Экран подписывает этим цифры.
 *
 * Параметры и видимость берутся у самого отчёта: запрос идёт под теми же
 * правами, что и его цифры, и не ищет закрытые проекты второй раз.
 */
async function boardReportBasis(
  params: unknown[], visibility: string, place: { acc: string; board: string }, filter: ReportFilter,
): Promise<ReportBasis> {
  const slice = reportSliceSql(filter);
  const row = (await reportQuery(
    `WITH t AS (
       SELECT DISTINCT r.id, ${isMeetingSql()} AS meeting, (TRUE ${slice}) AS in_slice
         FROM record_locations l
         JOIN records r ON r.id = l.record_id AND r.account_id = ${place.acc} AND r.deleted_at IS NULL
        WHERE l.account_id = ${place.acc} AND l.board_id = ${place.board} ${visibility}
     )
     SELECT COUNT(*)::int AS "boardTasks",
            COUNT(*) FILTER (WHERE in_slice)::int AS tasks,
            COUNT(*) FILTER (WHERE in_slice AND meeting)::int AS meetings
       FROM t`,
    params,
  )).rows[0] as { boardTasks?: number; tasks?: number; meetings?: number } | undefined;
  return {
    slice: filter.slice, discipline: filter.discipline,
    tasks: Number(row?.tasks ?? 0), boardTasks: Number(row?.boardTasks ?? 0), meetings: Number(row?.meetings ?? 0),
  };
}

export interface ManagerLoad {
  userId: number;
  name: string;
  cards: number;
  /**
   * Сделано задач — «в колонке «Готово» ИЛИ статус конечный», как в сводке
   * руководству. Очков никто не ставит, и «0/0 оч.» у каждого ничего не
   * говорило: без оценок прогресс считается по задачам (жучок №166).
   */
  doneCards: number;
  points: number;
  donePoints: number;
}

export interface ManagerRisk {
  kind: 'unestimated' | 'overdue' | 'stale' | 'wip';
  recordId: number | null;
  title: string;
  detail: string;
}

export interface ManagerReport {
  load: ManagerLoad[];
  unassigned: number;
  risks: ManagerRisk[];
  /** По каким задачам посчитано (GitLab #361). */
  basis: ReportBasis;
}

/**
 * Состояние спринта для руководителя проекта.
 *
 * Риски важнее сводных цифр: спринт срывается не оттого, что очков много, а
 * оттого, что задача неделю лежит без движения, у половины нет оценки или
 * один человек тянет втрое больше остальных.
 */
export async function managerReport(
  boardId: number, viewer: Viewer, filter: ReportFilter = NO_REPORT_FILTER,
): Promise<ManagerReport> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const params: unknown[] = [acc, boardId];
  // Срез по коду и направлению дописан к видимости: каждый запрос отчёта уже
  // несёт ${scope}, и срез «все» оставляет запросы прежними (GitLab #361).
  const visibility = recordReadScopeSql(viewer, params, await reportScope(viewer));
  const scope = `${visibility} ${reportSliceSql(filter)}`;

  const load = (await reportQuery(
    `SELECT u.id AS "userId",
            -- Имя с фамилией: в «Нагрузке» стояли два «Вячеслава», и понять,
            -- кто из них перегружен, было нельзя. Рядом, в WIP, фамилия есть.
            btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')) AS name,
            COUNT(*)::int AS cards,
            COUNT(*) FILTER (WHERE c.stage = 'done' OR st.active = false)::int AS "doneCards",
            COALESCE(SUM(${estimateSql(fieldOf(viewer, 'estimate'))}), 0) AS points,
            COALESCE(SUM(CASE WHEN c.stage = 'done' OR st.active = false
                              THEN ${estimateSql(fieldOf(viewer, 'estimate'))} END), 0) AS "donePoints"
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
       JOIN board_columns c ON c.id = l.column_id
       LEFT JOIN statuses st ON st.id = r.status_id
       -- Наблюдатели в «Нагрузку» не входят: задачу тянут исполнители (жучок №113).
       JOIN record_assignees ra ON ra.record_id = r.id AND ra.role <> 'auditor'
       JOIN users u ON u.id = ra.user_id
      WHERE l.account_id = $1 AND l.board_id = $2
        ${scope}
      GROUP BY u.id, u.name, u.surname
      ORDER BY points DESC, cards DESC`,
    params
  )).rows as ManagerLoad[];

  const unassigned = Number((await reportQuery(
    `SELECT COUNT(*)::int AS n
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
      WHERE l.account_id = $1 AND l.board_id = $2
        AND NOT EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = l.record_id AND ra.role <> 'auditor') ${scope}`,
    params
  )).rows[0]?.n ?? 0);

  // Залежавшиеся считаем по последнему переносу, а не по дате создания:
  // задача может висеть в бэклоге месяцами, и это нормально, а вот неделя
  // без движения в «В работе» — уже вопрос.
  const problems = (await reportQuery(
    `SELECT r.id, r.seq, r.title, c.name AS "columnName", c.stage,
            r.due_at AS "dueAt",
            ${estimateSql(fieldOf(viewer, 'estimate'))} AS estimate,
            (SELECT MAX(a.created_at) FROM record_actions a
              WHERE a.record_id = r.id AND a.payload->>'kind' = 'column_move'
                AND (a.payload->>'boardId')::bigint = $2) AS "movedAt"
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
       JOIN board_columns c ON c.id = l.column_id
      WHERE l.account_id = $1 AND l.board_id = $2 AND c.stage <> 'done'
        ${scope}
      ORDER BY r.id`,
    params
  )).rows as Array<{
    id: number; seq: number | null; title: string; columnName: string;
    stage: string; dueAt: string | null; estimate: number | null; movedAt: string | null;
  }>;

  const now = Date.now();
  const before = (await overdueBefore()).getTime();
  const risks: ManagerRisk[] = [];
  for (const p of problems) {
    const label = `#${p.seq ?? p.id} ${p.title}`;
    if (p.estimate == null) {
      risks.push({ kind: 'unestimated', recordId: p.id, title: label, detail: 'нет оценки' });
    }
    if (p.dueAt != null && new Date(p.dueAt).getTime() < before) {
      risks.push({ kind: 'overdue', recordId: p.id, title: label, detail: 'срок прошёл' });
    }
    if (p.stage === 'active' && p.movedAt != null) {
      const days = Math.floor((now - new Date(p.movedAt).getTime()) / 86400000);
      if (days >= STALE_DAYS) {
        risks.push({
          kind: 'stale', recordId: p.id, title: label,
          detail: `${days} дн. без движения в «${p.columnName}»`,
        });
      }
    }
  }

  // Превышение WIP — риск колонки, а не карточки: он про то, что команда
  // взялась за большее, чем договаривались тянуть одновременно.
  const wip = (await reportQuery(
    `SELECT c.name, c.wip_limit AS "wipLimit", COUNT(l.record_id)::int AS cards
       FROM board_columns c
       LEFT JOIN record_locations l ON l.column_id = c.id
         AND EXISTS (SELECT 1 FROM records r WHERE r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL ${scope})
      WHERE c.account_id = $1 AND c.board_id = $2 AND c.wip_limit IS NOT NULL
      GROUP BY c.id, c.name, c.wip_limit
     HAVING COUNT(l.record_id) > c.wip_limit`,
    params
  )).rows as Array<{ name: string; wipLimit: number; cards: number }>;
  for (const w of wip) {
    risks.push({
      kind: 'wip', recordId: null, title: `Колонка «${w.name}»`,
      detail: `${w.cards} задач при пределе ${w.wipLimit}`,
    });
  }

  return { load, unassigned, risks, basis: await boardReportBasis(params, visibility, { acc: '$1', board: '$2' }, filter) };
}

export interface ExecutiveBoard {
  id: number;
  name: string;
  /** Проект доски: одноимённых «Разработка» и «Бэклог» без него не различить (жучок №166). */
  projectName: string | null;
  kind: string;
  endsOn: string | null;
  totalCards: number;
  doneCards: number;
  totalPoints: number;
  donePoints: number;
  /** Проект доски отмечен продуктом (GitLab #358, #361). */
/** Тип проекта доски: внутренний или внешний; null — не указано. */
  projectKind: 'internal' | 'external' | null;
    isProduct: boolean;
}

/**
 * Сводка для руководства: что идёт прямо сейчас.
 *
 * Историю закрытых спринтов сюда не тянем — она уже лежит в итогах
 * (board_results) и показывается отдельно как скорость команды. Дублировать
 * её значило бы считать одно и то же двумя способами и однажды разойтись.
 *
 * Сделано — «в колонке «Готово» ИЛИ статус конечный», как в сводке доски
 * (boardSummary): по одной колонке закрытые в «Бэклоге» считались работой
 * (жучки №134, №166). Архивные доски (archived_at) сюда не попадали в список
 * досок, а в сводку попадали — теперь нет.
 */
export async function executiveReport(viewer: Viewer): Promise<ExecutiveBoard[]> {
  const acc = await accountId();
  const params: unknown[] = [acc];
  const scope = recordReadScopeSql(viewer, params, await reportScope(viewer));
  /*
   * Карточки — отдельным шагом, от размещений на открытых досках.
   *
   * Было: записи присоединялись к доскам условием видимости прямо в LEFT JOIN,
   * и планировщик проверял права у всех 58 тыс. записей аккаунта, а не у 5 тыс.
   * карточек на досках (#141). Закрытый проект доски отсекает проверка
   * проекта ниже: список скрытых записей включает и сами закрытые проекты.
   */
  const { rows } = await reportQuery(
    `WITH open_all AS MATERIALIZED (
       SELECT b.id, b.project_id FROM boards b
        WHERE b.account_id = $1 AND b.closed_at IS NULL AND b.archived_at IS NULL
     ),
     visible_projects AS MATERIALIZED (
       SELECT r.id FROM records r
        WHERE r.id IN (SELECT project_id FROM open_all WHERE project_id IS NOT NULL)
          AND r.account_id = $1 AND r.deleted_at IS NULL ${scope}
     ),
     open_boards AS MATERIALIZED (
       SELECT id FROM open_all
        WHERE project_id IS NULL OR project_id IN (SELECT id FROM visible_projects)
     ),
     cards AS (
       SELECT l.board_id,
              (c.stage = 'done' OR st.active = false) AS done,
              ${estimateSql(fieldOf(viewer, 'estimate'))} AS points
         FROM record_locations l
         JOIN open_boards ob ON ob.id = l.board_id
         JOIN board_columns c ON c.id = l.column_id
         JOIN records r ON r.id = l.record_id AND r.account_id = $1 AND r.deleted_at IS NULL
         LEFT JOIN statuses st ON st.id = r.status_id
        WHERE l.account_id = $1 ${scope}
     )
     SELECT b.id, b.name, p.title AS "projectName", b.kind, b.ends_on AS "endsOn",
            COALESCE(bool_or(pc.project_kind = 'internal'), false) AS "isProduct",
            max(pc.project_kind) AS "projectKind",
            COUNT(k.board_id)::int AS "totalCards",
            COUNT(k.board_id) FILTER (WHERE k.done)::int AS "doneCards",
            COALESCE(SUM(k.points), 0) AS "totalPoints",
            COALESCE(SUM(k.points) FILTER (WHERE k.done), 0) AS "donePoints"
       FROM open_boards ob
       JOIN boards b ON b.id = ob.id
       LEFT JOIN records p ON p.id = b.project_id AND p.account_id = b.account_id
       LEFT JOIN project_code pc ON pc.project_id = b.project_id AND pc.account_id = b.account_id
       LEFT JOIN cards k ON k.board_id = b.id
      GROUP BY b.id, b.name, p.title, b.kind, b.ends_on
      ORDER BY p.title NULLS LAST, b.position, b.id`,
    params
  );
  return rows.map((r: Record<string, unknown>) => ({
    ...(r as unknown as ExecutiveBoard),
    projectKind: r.projectKind === 'internal' || r.projectKind === 'external' ? r.projectKind : null,
    isProduct: r.isProduct === true,
    endsOn: r.endsOn ? new Date(String(r.endsOn)).toISOString().slice(0, 10) : null,
  }));
}

// ─── Поточные метрики доски (фаза 1 scrum-метрик по запросу команды) ─────────
//
// Считаются из уже существующих данных, без новых атрибутов задачи:
//   • Cycle Time — от первого взятия в работу до последнего закрытия;
//   • Lead Time — от создания задачи до последнего закрытия;
//   • WIP — сколько задач доски сейчас в колонке «В работе» и у кого;
//   • Факт vs оценка — минуты учёта времени против суммы estimate.
//
// Жучок №166 (QA, 17.10.2026): «Время выполнения 0 ч» при 117 выполненных
// и «Время цикла —». Причины были четыре, и все — в том, откуда брались даты:
//   1. Переходы искали только по payload.toKey, а до 09.09.2026 (dbb8519)
//      ключ в событие писался пустым — был только «to», номер статуса; так же
//      пишет и возврат из архива. Старая история не находилась вовсе. Теперь —
//      по ключу ИЛИ по номеру статуса.
//   2. Переход по колонке без проекции статуса (доски из Weeek: у всех колонок
//      один статус, «Готово» — стадией) статуса не менял, и закрытие на такой
//      доске не оставляло status_change. Теперь считается и перенос карточки
//      в колонку «Готово» этой доски (column_move), и в рабочую — как взятие.
//   3. Брался ПЕРВЫЙ переход в done: задача, закрытая при импорте и потом
//      переоткрытая, давала «время выполнения» в секунды, а переоткрытая и не
//      закрытая — вообще считалась сделанной. Теперь — только закрытые сейчас
//      и по ПОСЛЕДНЕМУ закрытию.
//   4. Задача, родившаяся закрытой (импорт кладёт её сразу в «Готово», запись
//      сделанного задним числом), давала 0 ч и тянула медиану к нулю. Такие —
//      закрыты меньше чем через минуту после создания — в выборку не идут;
//      сколько задач посчитано, отчёт говорит числом (leadSamples).
// Неизвестное — прочерк, а не ноль (docs/agent/consistency.md).

/** Закрыта быстрее — значит родилась закрытой: о скорости потока она ничего не говорит. */
const BORN_CLOSED = "interval '1 minute'";

export interface FlowMetrics {
  /**
   * ВЫПОЛНЕНО сейчас: в колонке «Готово» или со статусом «Выполнена».
   *
   * Не «закрыто», как в сводке доски и у руководства (там и отменённые —
   * active = false): время до отмены — не скорость работы, и отменённая
   * задача тянула бы время выполнения в любую сторону. Экран так и пишет —
   * «выполненных», а не «закрытых».
   */
  doneCount: number;
  /** По скольким из них посчитано время выполнения — у остальных нет истории. */
  leadSamples: number;
  /** По скольким посчитано время цикла: есть и взятие в работу, и закрытие. */
  cycleSamples: number;
  cycleAvgDays: number | null;
  cycleMedianDays: number | null;
  leadAvgDays: number | null;
  leadMedianDays: number | null;
  wip: number;
  wipByUser: Array<{ name: string; count: number }>;
  factMinutes: number;
  /**
   * Сумма оценок карточек доски — в ОЧКАХ, а не в часах.
   *
   * Поле называлось estimateHours, и отчёт печатал «5 ч» там, где на доске
   * стоит «5 очков». Очки — условная трудоёмкость, часы — измеренное время;
   * подменять одно другим значит врать в обе стороны.
   */
  estimatePoints: number;
  /** По каким задачам посчитано; встречи в скорость не входят (GitLab #361). */
  basis: ReportBasis;
}

export async function flowMetrics(
  boardId: number, viewer: Viewer, filter: ReportFilter = NO_REPORT_FILTER,
): Promise<FlowMetrics> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const params: unknown[] = [boardId, acc];
  const visibility = recordReadScopeSql(viewer, params, await reportScope(viewer));
  const scope = `${visibility} ${reportSliceSql(filter)}`;

  // Номера колонок и статусов — текстом: в payload они лежат JSON-числами, и
  // сравнение строк не уронит запрос на чужом, нечисловом значении.
  const flow = (await reportQuery(
    `WITH cols AS MATERIALIZED (
       SELECT id::text AS id, stage FROM board_columns WHERE board_id = $1 AND account_id = $2
     ),
     st AS MATERIALIZED (
       SELECT id::text AS id, key FROM statuses WHERE key IN ('in_progress', 'done')
     ),
     t AS (
       SELECT r.id, r.created_at,
              ${isMeetingSql()} AS meeting,
              (c.stage = 'done' OR s.key = 'done') AS done_now,
              LEAST(
                (SELECT MIN(a.created_at) FROM record_actions a
                  WHERE a.record_id = r.id AND a.type = 'status_change'
                    AND (a.payload->>'toKey' = 'in_progress'
                         OR a.payload->>'to' IN (SELECT id FROM st WHERE key = 'in_progress'))),
                (SELECT MIN(a.created_at) FROM record_actions a
                  WHERE a.record_id = r.id AND a.type = 'system' AND a.payload->>'kind' = 'column_move'
                    AND a.payload->>'columnId' IN (SELECT id FROM cols WHERE stage IN ('active', 'review')))
              ) AS started_at,
              GREATEST(
                (SELECT MAX(a.created_at) FROM record_actions a
                  WHERE a.record_id = r.id AND a.type = 'status_change'
                    AND (a.payload->>'toKey' = 'done'
                         OR a.payload->>'to' IN (SELECT id FROM st WHERE key = 'done'))),
                (SELECT MAX(a.created_at) FROM record_actions a
                  WHERE a.record_id = r.id AND a.type = 'system' AND a.payload->>'kind' = 'column_move'
                    AND a.payload->>'columnId' IN (SELECT id FROM cols WHERE stage = 'done'))
              ) AS closed_at
         FROM record_locations rl
         JOIN records r ON r.id = rl.record_id
         JOIN board_columns c ON c.id = rl.column_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE rl.board_id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL
          ${scope}
     ),
     f AS (
       -- Переоткрытая и не закрытая снова задача сделанной не считается.
       -- Встречи и звонки в скорость не входят: «выполнить встречу» — не поток
       -- разработки, и закрытая в тот же день встреча тянет медиану вниз.
       SELECT created_at, started_at, CASE WHEN done_now THEN closed_at END AS finished_at, done_now FROM t
        WHERE NOT meeting
     ),
     lead_t AS (
       SELECT EXTRACT(EPOCH FROM finished_at - created_at) AS sec FROM f
        WHERE finished_at IS NOT NULL AND finished_at - created_at >= ${BORN_CLOSED}
     ),
     cycle_t AS (
       SELECT EXTRACT(EPOCH FROM finished_at - started_at) AS sec FROM f
        WHERE finished_at IS NOT NULL AND started_at IS NOT NULL AND finished_at > started_at
     )
     SELECT (SELECT COUNT(*) FROM f WHERE done_now)::int AS "doneCount",
            (SELECT COUNT(*) FROM lead_t)::int AS "leadSamples",
            (SELECT COUNT(*) FROM cycle_t)::int AS "cycleSamples",
            (SELECT AVG(sec) FROM cycle_t) AS "cycleAvgSec",
            (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY sec) FROM cycle_t) AS "cycleMedSec",
            (SELECT AVG(sec) FROM lead_t) AS "leadAvgSec",
            (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY sec) FROM lead_t) AS "leadMedSec"`,
    params
  )).rows[0] as Record<string, unknown>;

  /*
   * «В работе» = колонка доски, а не статус записи.
   *
   * Отчёт считал по статусу, доска — по колонке: у одной и той же доски WIP
   * получался 2, а в колонке «В работе» лежала одна карточка. На доске главная
   * — колонка: её человек и двигает.
   */
  const wipRows = (await reportQuery(
    `SELECT COALESCE(u.name || ' ' || u.surname, '—') AS name, COUNT(DISTINCT r.id)::int AS count
       FROM record_locations rl
       JOIN board_columns c ON c.id = rl.column_id AND c.stage = 'active'
       JOIN records r ON r.id = rl.record_id AND r.deleted_at IS NULL
       LEFT JOIN record_assignees ra ON ra.record_id = r.id AND ra.role = 'assignee'
       LEFT JOIN users u ON u.id = ra.user_id
      WHERE rl.board_id = $1 AND r.account_id = $2
        ${scope}
      GROUP BY 1 ORDER BY 2 DESC`,
    params
  )).rows as Array<{ name: string; count: number }>;

  const wipTotal = Number((await reportQuery(
    `SELECT COUNT(DISTINCT rl.record_id)::int AS n
       FROM record_locations rl
       JOIN board_columns c ON c.id = rl.column_id AND c.stage = 'active'
       JOIN records r ON r.id = rl.record_id AND r.account_id = $2 AND r.deleted_at IS NULL
      WHERE rl.board_id = $1 AND rl.account_id = $2 ${scope}`,
    params
  )).rows[0].n);

  const effort = (await reportQuery(
      `SELECT COALESCE((SELECT SUM(te.minutes)::int FROM time_entries te
        JOIN records r ON r.id = te.record_id AND r.account_id = $2 AND r.deleted_at IS NULL
        WHERE te.record_id IN (SELECT record_id FROM record_locations WHERE board_id = $1) ${scope}), 0) AS "factMinutes",
      COALESCE((SELECT SUM(${estimateSql(fieldOf(viewer, 'estimate'))}) FROM record_locations rl
        JOIN records r ON r.id = rl.record_id AND r.account_id = $2 AND r.deleted_at IS NULL
        WHERE rl.board_id = $1 AND ${fieldOf(viewer, 'estimate')} ~ '^[0-9]+(\\.[0-9]+)?$' ${scope}), 0) AS "estimatePoints"`,
    params
  )).rows[0] as { factMinutes: number; estimatePoints: string | number };

  // Три знака после запятой (≈1,5 мин): с одним знаком всё короче 2,4 ч
  // становилось 0,0 дня, и экран честно печатал «0 ч» (жучок №166).
  const days = (sec: unknown): number | null =>
    sec == null ? null : Math.round((Number(sec) / 86_400) * 1000) / 1000;

  return {
    doneCount: Number(flow.doneCount ?? 0),
    leadSamples: Number(flow.leadSamples ?? 0),
    cycleSamples: Number(flow.cycleSamples ?? 0),
    cycleAvgDays: days(flow.cycleAvgSec),
    cycleMedianDays: days(flow.cycleMedSec),
    leadAvgDays: days(flow.leadAvgSec),
    leadMedianDays: days(flow.leadMedSec),
    // Карточка с двумя исполнителями попадает в две строки разбивки, поэтому
    // общий WIP считаем отдельно — иначе он больше, чем карточек на доске.
    wip: wipTotal,
    wipByUser: wipRows,
    factMinutes: Number(effort.factMinutes ?? 0),
    estimatePoints: Number(effort.estimatePoints ?? 0),
    basis: await boardReportBasis(params, visibility, { acc: '$2', board: '$1' }, filter),
  };
}
