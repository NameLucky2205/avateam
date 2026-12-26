// Сборка релиза до запуска (GitLab #392): ёмкость до срока, вехи, из чего складывается состав
// и что добавить из бэклога. Сам состав читает release-tasks.ts, паспорт — release-passport.ts.
//
// Всё посчитано правами смотрящего: чужих задач, вех и блокировок в ответе нет.
import { pool } from '../db.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { readBacklogItems, type BacklogItem } from './backlog.js';
import { MILESTONE_CARD_SQL } from './backlog-sql.js';
import { assertBoardCreate, boardCardBlockers, canChangeCardSql, createBoard } from './boards.js';
import { countAvailableWorkDaysUntil, FORECAST_HISTORY_WEEKS } from './forecast-math.js';
import { httpError } from './intake-common.js';
import { saveRelease } from './product-release-actions.js';
import { compositionOf, membershipsOf, openMembershipOf, parseReleaseTransferCount, readReleases, releaseHeads, type ReleaseHead } from './product-releases.js';
import { productGaps, projectsOfProduct, type ProductRef } from './products.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { readScopeForRecords } from './project-access.js';
import { forecastOf, readPaces, type ReleaseForecast } from './release-forecast.js';
import { releaseRowsOf } from './release-passport.js';
import { localDay } from './sprint-due.js';
import { visibleProjectTitles } from './visible-projects.js';
import { t } from '@avateam/shared';

export interface ReleaseCapacity {
  /** Последний день перед началом работы: сегодня или срок релиза, который идёт раньше. ГГГГ-ММ-ДД. */
  from: string;
  /** Чьего выпуска ждём; null — начинаем сразу. */
  after: string | null;
  /** Рабочих дней до срока; null — срока нет. */
  workDays: number | null;
  /** Что продукт закрывает за неделю в среднем за 12 недель. */
  weeklyTasks: number;
  /** null — закрытые задачи почти не оценены, в очках темп врал бы. */
  weeklyPoints: number | null;
  /** Когда закончим нынешний состав, если начать после from; null — открытых задач нет. */
  forecast: ReleaseForecast | null;
  historyWeeks: number;
  minWeeks: number;
}
export interface ReleaseBuildMilestone { id: number; title: string; dueAt: string | null; closed: boolean; criterion: string | null }
export interface ReleaseBuildPart {
  id: number;
  /** Веха релиза, к которой относится задача. */
  milestoneId: number | null;
  /** Задача в релизе через доску или веху: вынуть её можно только там. */
  viaBoard: boolean;
  canChange: boolean;
  /** Сколько раз задачу переносили между релизами (#416). */
  releaseTransferCount: number;
  /** Открытые задачи вне релиза, без которых эту не закончить. */
  waits: Array<{ id: number; key: string; title: string }>;
}
export interface ReleaseBuild { capacity: ReleaseCapacity; milestones: ReleaseBuildMilestone[]; parts: ReleaseBuildPart[] }

/** С какой доли оценённых закрытых задач темп считаем и в очках. То же правило, что у хода релиза. */
const POINTS_SHARE = 0.8;
const CRITERION = 300;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const atDay = (day: string): Date => new Date(`${day}T00:00:00Z`);

/** Срок релиза, который идёт сейчас и выходит раньше: до него команда занята им. */
export function startAfter(
  running: ReadonlyArray<{ name: string; version: string | null; endsOn: string | null }>, endsOn: string | null, today: string,
): { from: string; after: string | null } {
  const before = running.filter((r) => r.endsOn !== null && r.endsOn > today && (endsOn === null || r.endsOn < endsOn))
    .sort((a, b) => b.endsOn!.localeCompare(a.endsOn!))[0];
  return before ? { from: before.endsOn!, after: before.version ?? before.name } : { from: today, after: null };
}

async function readCapacity(viewer: Viewer, head: ReleaseHead): Promise<ReleaseCapacity> {
  const now = new Date();
  const today = localDay(now, await accountTimezone());
  const open = (await readReleases(viewer, { productIds: [head.productId] }, { openOnly: true }));
  const started = await releaseRowsOf(pool, open.map((r) => r.boardId));
  const { from, after } = startAfter(open.filter((r) => r.id !== head.id && started.get(r.boardId)?.startedAt), head.endsOn, today);
  const pace = (await readPaces(viewer, [head.productId], now)).get(head.productId)!;
  const own = open.find((r) => r.id === head.id);
  const left = own ? own.total - own.closed : 0;
  const forecast = forecastOf(pace, left, atDay(from));
  return {
    from, after, workDays: head.endsOn === null ? null : countAvailableWorkDaysUntil(atDay(from), head.endsOn),
    weeklyTasks: round1(pace.closed / FORECAST_HISTORY_WEEKS),
    weeklyPoints: pace.points > 0 && pace.estimated >= pace.closed * POINTS_SHARE ? round1(pace.points / FORECAST_HISTORY_WEEKS) : null,
    forecast: left > 0 ? forecast : null, historyWeeks: forecast.historyWeeks, minWeeks: forecast.minWeeks,
  };
}

async function readMilestones(viewer: Viewer, boardId: number, acc: number): Promise<ReleaseBuildMilestone[]> {
  const cards = (await pool.query<{ id: string }>(
    `SELECT r.id FROM boards b JOIN record_locations l ON l.board_id = b.id
       JOIN records r ON r.id = l.record_id AND r.deleted_at IS NULL
      WHERE b.id = $2 AND b.account_id = $1 AND ${MILESTONE_CARD_SQL}`, [acc, boardId])).rows.map((r) => Number(r.id));
  if (!cards.length) return [];
  const params: unknown[] = [acc, cards, CRITERION];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, cards));
  const { rows } = await pool.query<{ id: string; title: string; dueAt: Date | null; closed: boolean; criterion: string | null }>(
    `SELECT r.id, r.title, r.due_at AS "dueAt", NOT ${RECORD_OPEN_SQL} AS closed, left(NULLIF(btrim(page.plain), ''), $3) AS criterion
       FROM records r LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN record_pages page ON page.record_id = r.id AND page.account_id = r.account_id
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) ${scope}
      ORDER BY r.due_at NULLS LAST, r.id`, params);
  return rows.map((r) => ({
    id: Number(r.id), title: r.title, dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null, closed: r.closed, criterion: r.criterion,
  }));
}

async function readParts(viewer: Viewer, head: ReleaseHead, acc: number, milestones: ReadonlySet<number>): Promise<ReleaseBuildPart[]> {
  const ids = (await compositionOf([head], acc)).map((p) => p.recordId);
  if (!ids.length) return [];
  const visibility = await readScopeForRecords(viewer, ids);
  const params: unknown[] = [acc, ids];
  const scope = recordReadScopeSql(viewer, params, visibility);
  const canChange = canChangeCardSql(viewer, params);
  const [{ rows }, links, blocked] = await Promise.all([
    pool.query<{ id: string; parentId: string | null; canChange: boolean; releaseTransferCount: string | null }>(
      `SELECT r.id, r.parent_id AS "parentId", ${canChange} AS "canChange",
              r.data->>'releaseTransferCount' AS "releaseTransferCount"
         FROM records r JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}
        ORDER BY r.id`, params),
    membershipsOf(ids), boardCardBlockers(ids, acc, viewer),
  ]);
  const inside = new Set(ids);
  const main = openMembershipOf(links);
  return rows.map((r) => {
    const id = Number(r.id);
    const parent = r.parentId == null ? null : Number(r.parentId);
    return {
      id, milestoneId: parent !== null && milestones.has(parent) ? parent : null, viaBoard: main.get(id)?.viaBoard === true,
      canChange: r.canChange === true,
      releaseTransferCount: parseReleaseTransferCount(r.releaseTransferCount),
      waits: (blocked.get(id)?.blockedBy ?? []).filter((b) => !b.hidden && !inside.has(b.id)),
    };
  });
}

/** null — доска не релиз, релиз закрыт или человек его не видит. */
export async function readReleaseBuild(viewer: Viewer, boardId: number): Promise<ReleaseBuild | null> {
  return runWithActorPermissions(viewer.userId, async () => {
    const head = (await releaseHeads(viewer, { boardIds: [boardId] }, { openOnly: true }))[0];
    if (!head) return null;
    const acc = await accountId();
    const [capacity, milestones] = await Promise.all([readCapacity(viewer, head), readMilestones(viewer, boardId, acc)]);
    return { capacity, milestones, parts: await readParts(viewer, head, acc, new Set(milestones.map((m) => m.id))) };
  });
}

// --- Что добавить из бэклога ---

export interface ReleaseSuggestion {
  id: number;
  key: string;
  title: string;
  projectName: string;
  estimate: number | null;
  /** Чего не хватает до «готова к спринту»; пусто — готова. */
  lacks: string[];
}
export interface ReleaseSuggestions { total: number; ready: number; items: ReleaseSuggestion[] }

const SUGGESTIONS = 30;

/** Веха здесь не нужна: её задача получит в релизе. */
export function lacksOf(i: Pick<BacklogItem, 'estimate' | 'hasDescription' | 'hasAcceptance' | 'blockers'>): string[] {
  return [
    ...(i.blockers ? ['ждёт другую задачу'] : []), ...(i.estimate === null ? ['без оценки'] : []),
    ...(i.hasDescription ? [] : ['без описания']), ...(i.hasAcceptance ? [] : ['без критерия приёмки']),
  ];
}

/** Задачи бэклога продукта, которых ещё нет ни в одном релизе: готовые сверху, дальше — порядок очереди. */
export async function suggestForRelease(viewer: Viewer, boardId: number): Promise<ReleaseSuggestions> {
  return runWithActorPermissions(viewer.userId, async () => {
    const head = (await releaseHeads(viewer, { boardIds: [boardId] }, { openOnly: true }))[0];
    if (!head) return { total: 0, ready: 0, items: [] };
    const titles = await visibleProjectTitles(viewer, await projectsOfProduct(head.productId));
    // Очередь проекта — тяжёлый запрос: все разом заняли бы соединения с базой.
    const found: Array<BacklogItem & { projectName: string }> = [];
    for (const [projectId, projectName] of titles) {
      found.push(...(await readBacklogItems(projectId, viewer)).filter((i) => i.canChange).map((i) => ({ ...i, projectName })));
    }
    const taken = openMembershipOf(await membershipsOf(found.map((i) => i.id)));
    const free = found.filter((i) => !taken.has(i.id)).map((i) => ({ ...i, lacks: lacksOf(i) }));
    const ready = free.filter((i) => !i.lacks.length);
    const shown = [...ready, ...free.filter((i) => i.lacks.length)].slice(0, SUGGESTIONS);
    const keyOf = taskKeyFormatter(await projectKeysOfRecords(shown.map((i) => i.id), await accountId()));
    return {
      total: free.length, ready: ready.length,
      items: shown.map((i) => ({ id: i.id, key: keyOf(i.id), title: i.title, projectName: i.projectName, estimate: i.estimate, lacks: i.lacks })),
    };
  });
}

// --- Новый релиз ---

/** Продукты, где человек вправе завести релиз, и чего им для этого не хватает. */
export interface ReleaseProduct extends ProductRef { gaps: string[] }

/** only — продукт открытого проекта; null — все видимые. */
export async function productsForRelease(viewer: Viewer, only: number | null): Promise<ReleaseProduct[]> {
  if (viewer.isStaff === false) return [];
  const { rows } = await pool.query<{ id: string }>(
    `SELECT project_id AS id FROM project_code WHERE account_id = $1 AND is_product_root AND ($2::bigint IS NULL OR project_id = $2)`,
    [await accountId(), only]);
  const titles = await visibleProjectTitles(viewer, rows.map((r) => Number(r.id)));
  const found = await Promise.all([...titles].map(async ([id, title]): Promise<ReleaseProduct[]> => {
    try {
      await assertBoardCreate(id, viewer);
    } catch (e) {
      if ((e as { status?: number }).status === 403) return [];
      throw e;
    }
    return [{ id, title, gaps: await productGaps(id) }];
  }));
  return found.flat().sort((a, b) => a.title.localeCompare(b.title, 'ru'));
}

export interface NewRelease { productId: number; name: string; version?: string | null; endsOn?: string | null }

/** Завести релиз: доска вех продукта и сразу релиз на ней. Всё, из-за чего откажут, проверяем до доски. */
export async function createRelease(input: NewRelease, viewer: Viewer): Promise<ReleaseHead> {
  const product = (await productsForRelease(viewer, input.productId))[0];
  if (!product) throw httpError(403, 'Завести релиз может ответственный за продукт или администратор');
  if (product.gaps.length) throw httpError(409, t('У продукта не хватает: {v0}. Без этого релиз не завести', { v0: product.gaps.join(', ') }));
  const board = await createBoard({ name: input.name, kind: 'milestones', projectId: product.id }, viewer.userId, viewer);
  return saveRelease(board.id, { version: input.version ?? null, endsOn: input.endsOn ?? null }, viewer);
}
