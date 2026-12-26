/**
 * Аналитика по проектам: сколько задач, кто их делает — люди или агенты, во
 * что обошлось время и токены, и как всё это менялось по неделям.
 *
 * Зачем считать на сервере. Данные лежат в пяти таблицах (записи, размещения на
 * досках, исполнители, время, расход агентов), и собирать их в браузере значило
 * бы тянуть туда десятки тысяч строк ради нескольких чисел.
 *
 * Как задача относится к проекту. У половины задач проект проставлен прямо в
 * записи, у остальных — нет, зато их карточка лежит на доске проекта. Считаем и
 * то и другое: сначала собственный проект записи, иначе проект её доски
 * (первичное размещение важнее). Иначе аналитика по половине работы молчала бы.
 */
import { pool } from '../db.js';
import { displayNameSql } from '../user-name.js';
import { projectRepositories, type ProjectLink, type ProjectRepository } from './project-links.js';
import { EMPTY_PROJECT_CODE, getProjectCode, projectCodeFlags, type ProjectCode, type ProjectCodeMode } from './project-code.js';
import { visibleProjectsAmong } from './visible-projects.js';
import { accountId } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { notHiddenSql, readScopeOf, type ReadScope } from './project-access.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { overdueBefore } from '../overdue.js';

/** Сколько недель показываем по умолчанию: квартал активности. */
export const DEFAULT_WEEKS = 12;
const MAX_WEEKS = 52;

export interface ProjectTasks {
  total: number;
  open: number;
  closed: number;
  /** Открытые с прошедшим сроком — кроме неразобранных перенесённых (unsorted). */
  overdue: number;
  /**
   * Не разобрано: открытые с прошедшим сроком, перенесённые из Planfix/Weeek и
   * без исполнителя в AVATEAM (GitLab #168). На боевом 22.10.2026 это 1212 из
   * 1257 просроченных, у «ВНУТРЕННИХ ДОКУМЕНТОВ» (#2110) — все 710: статусы
   * «Ожидаем АКТ», «Оформление в бухгалтерии» с давними сроками из Planfix.
   * Исполнители Planfix сотрудниками AVATEAM не стали (#16), и задача ничья —
   * это не пожар, а хвост переноса. overdue + unsorted — то же, что
   * «Задачи → Просроченные» по проекту.
   */
  unsorted: number;
  /** Открытых без исполнителя (только в разборе проекта). */
  unassigned?: number;
  /** Из них перенесённых из Planfix/Weeek. */
  unassignedImported?: number;
}

export interface SideTotals {
  /** Сколько задач закрыто этой стороной (по исполнителю). */
  closed: number;
  minutes: number;
}

export interface ProjectRow {
  projectId: number;
  name: string;
  status?: string | null;
  statusKey?: string | null;
  hasOwner: boolean;
  /** Проект объявлен продуктом (GitLab #358). */
/** Тип проекта: внутренний или внешний; null — не указано. */
  kind: 'internal' | 'external' | null;
  /** Ключ задач проекта; null — общий AVA. */
  taskKey: string | null;
  /** Родительский проект; null — верхний уровень или родитель смотрящему не виден. */
  parentId: number | null;
  /** Отмечен как «сам продукт» (GitLab #386). */
  isProductRoot: boolean;
    isProduct: boolean;
  /** Где код проекта; null — не указано. */
  codeMode: ProjectCodeMode | null;
  /** Адрес логотипа проекта; null — логотипа нет (GitLab #372). */
  logoUrl: string | null;
  tasks: ProjectTasks;
  people: SideTotals;
  agents: SideTotals;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  /** События по неделям (старые слева) — для спарклайна активности. */
  activity: number[];
}

export interface WeekPoint {
  /** Понедельник недели, YYYY-MM-DD. */
  week: string;
  created: number;
  closed: number;
  minutes: number;
  tokens: number;
}

export interface Performer {
  userId: number;
  name: string;
  login: string;
  isAgent: boolean;
  assigned: number;
  closed: number;
  minutes: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
}

export interface ProjectDetail {
  projectId: number;
  name: string;
  tasks: ProjectTasks;
  weeks: WeekPoint[];
  performers: Performer[];
  members: Array<{ userId: number; name: string; role: string }>;
  repositories: ProjectRepository[];
  /** Что о коде проекта объявлено явно: продукт, где код, репозитории (GitLab #358). */
  code: ProjectCode;
}

/**
 * Задача → проект. Общий кусок для всех запросов ниже.
 *
 * $1 — аккаунт. Первичное размещение выигрывает у остальных: задача может
 * лежать на нескольких досках, и «своя» доска у неё одна.
 */
function taskProjectCte(viewer: Viewer | undefined, params: unknown[], scope: ReadScope = {}): string {
  const readScope = viewer ? recordReadScopeSql(viewer, params, scope) : '';
  return `
  task_project AS (
    SELECT r.id AS record_id,
           COALESCE(r.project_id, (
             SELECT b.project_id FROM record_locations l
               JOIN boards b ON b.id = l.board_id
              WHERE l.record_id = r.id AND b.project_id IS NOT NULL
              ORDER BY l.is_primary DESC, l.board_id
              LIMIT 1
           )) AS project_id,
           r.due_at, r.created_at, ${RECORD_OPEN_SQL} AS is_open,
           -- Перенесена из старой системы (Planfix, Weeek) — #168.
           (r.data ? '_planfix' OR r.data ? '_weeekId') AS imported,
           NOT EXISTS (SELECT 1 FROM record_assignees na
                        WHERE na.record_id = r.id AND na.role = 'assignee') AS unassigned
      FROM records r
      JOIN object_types ot ON ot.id = r.object_type_id
      LEFT JOIN statuses s ON s.id = r.status_id
     WHERE r.account_id = $1 AND ot.key = 'task' AND r.deleted_at IS NULL ${readScope}
  )`;
}

/**
 * «Просрочено» и «не разобрано» (GitLab #168): неразобранная — перенесённая
 * без исполнителя в AVATEAM; в «Просрочено» она не входит, считается рядом.
 */
function overdueCountsSql(overdueIdx: number): string {
  const late = `is_open AND due_at < $${overdueIdx}`;
  return `count(*) FILTER (WHERE ${late} AND NOT (imported AND unassigned))::int AS overdue,
              count(*) FILTER (WHERE ${late} AND imported AND unassigned)::int AS unsorted`;
}

/** Событие закрытия задачи: перевод в неактивный статус. */
const CLOSED_EVENT = `a.type IN ('status_change','status_changed') AND a.payload->>'toActive' = 'false'`;

function clampWeeks(weeks: number | undefined): number {
  if (!weeks || !Number.isFinite(weeks)) return DEFAULT_WEEKS;
  return Math.min(Math.max(Math.trunc(weeks), 1), MAX_WEEKS);
}

const num = (v: unknown): number => Number(v ?? 0);

/** Сводка по всем проектам, у которых есть хоть одна задача. */
export async function projectRows(weeks = DEFAULT_WEEKS, viewer?: Viewer): Promise<ProjectRow[]> {
  const acc = await accountId();
  const w = clampWeeks(weeks);
  const params: unknown[] = [acc, w];
  let projectScope = '';
  // Видимость проектов — списками один раз на экран (readScopeOf): обход
  // стоял трижды — у проектов, их записей и задач (аудит 22.10.2026).
  const scope = viewer ? await readScopeOf(viewer) : {};
  if (viewer) {
    projectScope = `AND ${notHiddenSql('p.id', scope.hiddenIds ?? [], params)}`;
    const readScope = recordReadScopeSql(viewer, params, scope);
    projectScope += ` AND EXISTS (SELECT 1 FROM records r WHERE r.id = p.id ${readScope})`;
  }
  const taskCte = taskProjectCte(viewer, params, scope);
  // Просрочено — день срока прошёл, а не «раньше текущей минуты» (overdue.ts).
  const overdueIdx = params.push((await overdueBefore()).toISOString());

  const { rows } = await pool.query(
    `WITH ${taskCte},
     counted AS (
       SELECT project_id,
              count(*)::int AS total,
              count(*) FILTER (WHERE is_open)::int AS open,
              count(*) FILTER (WHERE NOT is_open)::int AS closed,
              ${overdueCountsSql(overdueIdx)}
         FROM task_project WHERE project_id IS NOT NULL GROUP BY project_id
     ),
     -- Время: чей вклад, считаем по тому, кто его записал.
     spent AS (
       SELECT tp.project_id, u.kind,
              COALESCE(SUM(t.minutes), 0)::int AS minutes
         FROM time_entries t
         JOIN task_project tp ON tp.record_id = t.record_id
         JOIN users u ON u.id = t.user_id
        WHERE t.account_id = $1
        GROUP BY 1, 2
     ),
     -- Закрытые задачи по стороне: смотрим исполнителей закрытой задачи.
     closers AS (
       SELECT tp.project_id, u.kind, count(DISTINCT tp.record_id)::int AS closed
         FROM task_project tp
         JOIN record_assignees ra ON ra.record_id = tp.record_id AND ra.role <> 'auditor'
         JOIN users u ON u.id = ra.user_id
        WHERE NOT tp.is_open
        GROUP BY 1, 2
     ),
     tokens AS (
       SELECT tp.project_id,
              COALESCE(SUM(ua.tokens_in), 0)::bigint AS t_in,
              COALESCE(SUM(ua.tokens_out), 0)::bigint AS t_out,
              COALESCE(SUM(ua.tokens_cached), 0)::bigint AS t_cached
         FROM record_agent_usage ua
         JOIN task_project tp ON tp.record_id = ua.record_id
        WHERE ua.account_id = $1
        GROUP BY 1
     ),
     -- Активность недели: любое действие по задачам проекта.
     act AS (
       SELECT tp.project_id,
              date_trunc('week', a.created_at) AS week,
              count(*)::int AS n
         FROM record_actions a
         JOIN task_project tp ON tp.record_id = a.record_id
        WHERE a.created_at >= date_trunc('week', now()) - ($2::int - 1) * interval '1 week'
        GROUP BY 1, 2
     )
     SELECT p.id AS "projectId", p.title AS name, ps.name AS status, ps.key AS "statusKey",
            EXISTS (SELECT 1 FROM record_assignees a JOIN users u ON u.id = a.user_id
                     WHERE a.record_id = p.id AND a.role = 'assignee' AND u.account_id = $1
                       AND u.status = 'active' AND u.is_staff) AS "hasOwner",
            c.total, c.open, c.closed, c.overdue, c.unsorted,
            COALESCE((SELECT minutes FROM spent WHERE spent.project_id = p.id AND kind <> 'agent'), 0) AS "peopleMinutes",
            COALESCE((SELECT minutes FROM spent WHERE spent.project_id = p.id AND kind = 'agent'), 0) AS "agentMinutes",
            COALESCE((SELECT closed FROM closers WHERE closers.project_id = p.id AND kind <> 'agent'), 0) AS "peopleClosed",
            COALESCE((SELECT closed FROM closers WHERE closers.project_id = p.id AND kind = 'agent'), 0) AS "agentClosed",
            COALESCE(tk.t_in, 0) AS "tokensIn", COALESCE(tk.t_out, 0) AS "tokensOut",
            COALESCE(tk.t_cached, 0) AS "tokensCached",
            COALESCE((
              SELECT jsonb_object_agg(to_char(week, 'YYYY-MM-DD'), n) FROM act WHERE act.project_id = p.id
            ), '{}'::jsonb) AS activity
       FROM counted c
       JOIN records p ON p.id = c.project_id AND p.account_id = $1
       LEFT JOIN statuses ps ON ps.id = p.status_id
       LEFT JOIN tokens tk ON tk.project_id = p.id
      WHERE p.deleted_at IS NULL ${projectScope}
      ORDER BY c.open DESC, c.total DESC`,
    params
  );

  const flags = await projectCodeFlags();
  // Родителя показываем, только если смотрящий его видит: номер закрытого проекта — тоже утечка.
  const parentOf = (id: unknown): number | null => flags.get(num(id))?.parentId ?? null;
  const parents = viewer ? await visibleProjectsAmong(viewer, rows.map((r) => parentOf(r.projectId))) : null;
  const scale = weekKeys(w);
  return rows.map((r) => {
    const act = (r.activity ?? {}) as Record<string, number>;
    return {
      projectId: num(r.projectId),
      name: String(r.name ?? ''),
      status: r.status == null ? null : String(r.status),
      statusKey: r.statusKey == null ? null : String(r.statusKey),
      hasOwner: r.hasOwner === true,
      kind: flags.get(num(r.projectId))?.kind ?? null,
      taskKey: flags.get(num(r.projectId))?.taskKey ?? null,
      parentId: !parents || parents.has(parentOf(r.projectId) ?? 0) ? parentOf(r.projectId) : null,
      isProductRoot: flags.get(num(r.projectId))?.isProductRoot === true,
      isProduct: flags.get(num(r.projectId))?.isProduct === true,
      codeMode: flags.get(num(r.projectId))?.codeMode ?? null,
      logoUrl: flags.get(num(r.projectId))?.logoUrl ?? null,
      tasks: {
        total: num(r.total), open: num(r.open), closed: num(r.closed), overdue: num(r.overdue), unsorted: num(r.unsorted),
      },
      people: { closed: num(r.peopleClosed), minutes: num(r.peopleMinutes) },
      agents: { closed: num(r.agentClosed), minutes: num(r.agentMinutes) },
      tokensIn: num(r.tokensIn),
      tokensOut: num(r.tokensOut),
      tokensCached: num(r.tokensCached),
      activity: scale.map((k) => num(act[k])),
    };
  });
}

/**
 * Ключи недель (понедельники) от старой к текущей — общая шкала для всех
 * проектов: без неё спарклайны рисовались бы каждый в своём масштабе.
 */
export function weekKeys(weeks: number, now: Date = new Date()): string[] {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  // ISO-неделя начинается с понедельника; getUTCDay(): 0 — воскресенье.
  const shift = (monday.getUTCDay() + 6) % 7;
  monday.setUTCDate(monday.getUTCDate() - shift);
  const out: string[] = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const d = new Date(monday);
    d.setUTCDate(d.getUTCDate() - i * 7);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Разбор одного проекта: динамика по неделям и кто сколько сделал. */
export async function projectDetail(projectId: number, weeks = DEFAULT_WEEKS, viewer?: Viewer): Promise<ProjectDetail | null> {
  const acc = await accountId();
  const w = clampWeeks(weeks);
  const headParams: unknown[] = [projectId, acc];
  const scope = viewer ? await readScopeOf(viewer) : {};
  const projectScope = viewer ? recordReadScopeSql(viewer, headParams, scope) : '';

  const head = (await pool.query(
    `SELECT r.id, r.title FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project'
        AND r.deleted_at IS NULL ${projectScope}`,
    headParams
  )).rows[0] as { id: number; title: string } | undefined;
  if (!head) return null;
  const taskParams: unknown[] = [acc, projectId];
  const seriesParams: unknown[] = [acc, projectId, w];
  const peopleParams: unknown[] = [acc, projectId];
  const taskCte = taskProjectCte(viewer, taskParams, scope);
  const seriesCte = taskProjectCte(viewer, seriesParams, scope);
  const peopleCte = taskProjectCte(viewer, peopleParams, scope);
  const overdueIdx = taskParams.push((await overdueBefore()).toISOString());

  const [tasks, series, people, links, members] = await Promise.all([
    pool.query(
      `WITH ${taskCte}
       SELECT count(*)::int AS total,
              count(*) FILTER (WHERE is_open)::int AS open,
              count(*) FILTER (WHERE NOT is_open)::int AS closed,
              ${overdueCountsSql(overdueIdx)},
              count(*) FILTER (WHERE is_open AND unassigned)::int AS unassigned,
              count(*) FILTER (WHERE is_open AND unassigned AND imported)::int AS "unassignedImported"
         FROM task_project WHERE project_id = $2`,
      taskParams
    ),
    pool.query(
      `WITH ${seriesCte},
       mine AS (SELECT record_id, created_at FROM task_project WHERE project_id = $2),
       since AS (SELECT date_trunc('week', now()) - ($3::int - 1) * interval '1 week' AS from_week)
       SELECT to_char(week, 'YYYY-MM-DD') AS week,
              SUM(created)::int AS created, SUM(closed)::int AS closed,
              SUM(minutes)::int AS minutes, SUM(tokens)::bigint AS tokens
         FROM (
           SELECT date_trunc('week', m.created_at) AS week, 1 AS created, 0 AS closed, 0 AS minutes, 0 AS tokens
             FROM mine m WHERE m.created_at >= (SELECT from_week FROM since)
           UNION ALL
           SELECT date_trunc('week', a.created_at), 0, 1, 0, 0
             FROM record_actions a JOIN mine m ON m.record_id = a.record_id
            WHERE ${CLOSED_EVENT} AND a.created_at >= (SELECT from_week FROM since)
           UNION ALL
           SELECT date_trunc('week', COALESCE(t.spent_on::timestamptz, t.created_at)), 0, 0, t.minutes, 0
             FROM time_entries t JOIN mine m ON m.record_id = t.record_id
            WHERE t.account_id = $1
              AND COALESCE(t.spent_on::timestamptz, t.created_at) >= (SELECT from_week FROM since)
           UNION ALL
           SELECT date_trunc('week', ua.created_at), 0, 0, 0,
                  ua.tokens_in + ua.tokens_out + ua.tokens_cached
             FROM record_agent_usage ua JOIN mine m ON m.record_id = ua.record_id
            WHERE ua.account_id = $1 AND ua.created_at >= (SELECT from_week FROM since)
         ) x
        GROUP BY week ORDER BY week`,
      seriesParams
    ),
    pool.query(
      `WITH ${peopleCte},
       mine AS (SELECT record_id, is_open FROM task_project WHERE project_id = $2)
       SELECT u.id AS "userId", u.login,
              COALESCE(NULLIF(TRIM(u.name || ' ' || COALESCE(u.surname, '')), ''), u.login) AS name,
              (u.kind = 'agent') AS "isAgent",
              COUNT(DISTINCT ra.record_id)::int AS assigned,
              COUNT(DISTINCT ra.record_id) FILTER (WHERE NOT m.is_open)::int AS closed,
              COALESCE((SELECT SUM(t.minutes) FROM time_entries t
                         JOIN mine m2 ON m2.record_id = t.record_id
                        WHERE t.user_id = u.id AND t.account_id = $1), 0)::int AS minutes,
              COALESCE((SELECT SUM(ua.tokens_in) FROM record_agent_usage ua
                         JOIN mine m3 ON m3.record_id = ua.record_id
                        WHERE ua.agent_id = u.id AND ua.account_id = $1), 0)::bigint AS "tokensIn",
              COALESCE((SELECT SUM(ua.tokens_out) FROM record_agent_usage ua
                         JOIN mine m4 ON m4.record_id = ua.record_id
                        WHERE ua.agent_id = u.id AND ua.account_id = $1), 0)::bigint AS "tokensOut",
              COALESCE((SELECT SUM(ua.tokens_cached) FROM record_agent_usage ua
                         JOIN mine m5 ON m5.record_id = ua.record_id
                        WHERE ua.agent_id = u.id AND ua.account_id = $1), 0)::bigint AS "tokensCached"
         FROM record_assignees ra
         JOIN mine m ON m.record_id = ra.record_id
         JOIN users u ON u.id = ra.user_id
        -- Наблюдатель задачу не тянет — в разбивке по людям его нет (жучок №113).
        WHERE ra.role <> 'auditor'
        GROUP BY u.id, u.login, u.name, u.surname, u.kind
        ORDER BY assigned DESC, closed DESC
        LIMIT 50`,
      peopleParams
    ),
    // Сначала ограничиваем связи проектом и доступными пользователю задачами.
    // Один коммит может относиться к нескольким задачам того же проекта.
    viewer?.isStaff ? pool.query<ProjectLink>(
      `WITH ${peopleCte},
       visible AS (
         SELECT record_id FROM task_project WHERE project_id = $2
         UNION ALL SELECT $2::bigint
       ), latest AS (
         SELECT l.repo_id, l.kind, l.ref, max(l.created_at) AS recent
         FROM visible v JOIN git_links l ON l.record_id = v.record_id AND l.account_id = $1
         WHERE l.kind IN ('commit', 'mr') AND NOT l.missing
         GROUP BY l.repo_id, l.kind, l.ref
       ), ranked AS (
         SELECT *, row_number() OVER (PARTITION BY repo_id ORDER BY recent DESC, kind, ref) AS rn
         FROM latest
       )
       SELECT g.base_url AS "baseUrl", g.project_path AS "projectPath", g.provider, l.kind, l.ref
       FROM ranked l JOIN git_repos g ON g.id = l.repo_id AND g.account_id = $1
       WHERE l.rn <= 3 ORDER BY l.recent DESC, l.repo_id, l.rn`,
      peopleParams,
    ) : null,
    viewer?.isStaff ? pool.query<{ userId: number; name: string; role: string }>(
      `SELECT u.id AS "userId", ${displayNameSql('u')} AS name, ra.role
         FROM record_assignees ra JOIN users u ON u.id = ra.user_id AND u.account_id = $1
        WHERE ra.record_id = $2 ORDER BY ra.assigned_seq`,
      [acc, projectId],
    ) : null,
  ]);

  const t = tasks.rows[0] ?? {};
  const byWeek = new Map<string, WeekPoint>();
  for (const r of series.rows) {
    byWeek.set(String(r.week), {
      week: String(r.week),
      created: num(r.created), closed: num(r.closed),
      minutes: num(r.minutes), tokens: num(r.tokens),
    });
  }

  return {
    projectId: num(head.id),
    name: String(head.title ?? ''),
    members: (members?.rows ?? []).map(r => ({ ...r, userId: num(r.userId) })),
    repositories: projectRepositories(links?.rows ?? []),
    code: viewer?.isStaff ? await getProjectCode(num(head.id), viewer) : EMPTY_PROJECT_CODE,
    tasks: {
      total: num(t.total), open: num(t.open), closed: num(t.closed), overdue: num(t.overdue), unsorted: num(t.unsorted),
      unassigned: num(t.unassigned), unassignedImported: num(t.unassignedImported),
    },
    // Пустые недели тоже показываем: провал в активности — это тоже факт.
    weeks: weekKeys(w).map((week) => byWeek.get(week) ?? { week, created: 0, closed: 0, minutes: 0, tokens: 0 }),
    performers: people.rows.map((r) => ({
      userId: num(r.userId),
      name: String(r.name ?? ''),
      login: String(r.login ?? ''),
      isAgent: r.isAgent === true,
      assigned: num(r.assigned),
      closed: num(r.closed),
      minutes: num(r.minutes),
      tokensIn: num(r.tokensIn),
      tokensOut: num(r.tokensOut),
      tokensCached: num(r.tokensCached),
    })),
  };
}
