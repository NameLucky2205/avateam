// Кросс-проектные блокеры на карточках спринта и в карточке релиза (GitLab #432).
//
// Если задача в проекте A ждёт открытую задачу из другого проекта B:
//   • при наличии доступа к задаче B показываем её ключ, название и проект B;
//   • если задача B лежит в приватном проекте, недоступном смотрящему, всё равно
//     показываем факт наличия кросс-проектного блокера, но строго маскируем детали
//     (hidden: true, title: 'Скрытая задача другого проекта', projectId: null,
//     projectName: null, key: 'Скрыто') — ни название задачи, ни имя/id закрытого
//     проекта наружу не утекают.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { compositionOf, releaseHeads } from './product-releases.js';
import { readScopeForRecords, readScopeOf, type ReadScope } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectTitles } from './visible-projects.js';

export const HIDDEN_CROSS_PROJECT_BLOCKER_TITLE = 'Скрытая задача другого проекта';
export const HIDDEN_CROSS_PROJECT_BLOCKER_KEY = 'Скрыто';

/** Проект задачи по алиасу таблицы records (та же логика, что TASK_PROJECT_SQL). */
export function taskProjectSql(alias: string): string {
  return `COALESCE(${alias}.project_id, (
    SELECT bp.project_id FROM record_locations rl JOIN boards bp ON bp.id = rl.board_id
     WHERE rl.record_id = ${alias}.id AND bp.project_id IS NOT NULL
     ORDER BY rl.is_primary DESC, rl.board_id LIMIT 1))`;
}

/** Принадлежит ли блокер другому проекту относительно заблокированной задачи. */
export function isCrossProjectBlocker(
  cardProjectId: number | null | undefined,
  blockerProjectId: number | null | undefined,
): boolean {
  if (blockerProjectId == null) return false;
  return cardProjectId == null || cardProjectId !== blockerProjectId;
}

/** Строка открытой связи блокировки карточки для пакетной агрегации (GitLab #155, #335, #432). */
export interface CardBlockerRow {
  cardId: number | string;
  blockerId: number | string;
  blockerTitle: string | null;
  /** 'blocked_by' (по умолчанию) — карточка ждёт blockerId; 'blocking' — карточка блокирует blockerId. */
  direction?: 'blocked_by' | 'blocking';
  cardProjectId?: number | string | null;
  blockerProjectId?: number | string | null;
  /** Видна ли блокирующая запись смотрящему по recordReadScopeSql. */
  blockerVisible?: boolean | null;
}

export interface CardBlockerEntry {
  id: number;
  key: string;
  title: string;
  /** Заполняется для кросс-проектных блокеров (null — если проект скрыт или недоступен). */
  projectId?: number | null;
  projectName?: string | null;
  crossProject?: boolean;
  hidden?: boolean;
}

export interface CardBlockerSummary {
  blockedByCount: number;
  blockedByTitles: string[];
  blockedByKeys: string[];
  blockedBy: CardBlockerEntry[];
  blockingCount: number;
}

export interface CrossProjectBlockerRef {
  /** null для скрытой задачи чужого закрытого проекта — ID не раскрывается. */
  id: number | null;
  key: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  crossProject: true;
  hidden: boolean;
}

export interface ReleaseCrossProjectBlockerRisk {
  taskId: number;
  taskKey: string;
  taskTitle: string;
  taskProjectId: number | null;
  taskProjectName: string | null;
  blocker: CrossProjectBlockerRef;
}

export interface ReleaseCrossProjectBlockersResult {
  boardId: number;
  releaseId: number;
  count: number;
  items: ReleaseCrossProjectBlockerRisk[];
}

function toProjectId(raw: number | string | null | undefined): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Свести пакетные строки открытых блокеров и блокируемых задач по карточкам без дублей
 * (если одновременно заданы A blocks B и B depends on A — это один блокер).
 * Для скрытых кросс-проектных блокеров строго маскирует id, key, title, projectId и projectName.
 */
export function summarizeCardBlockers(rows: readonly CardBlockerRow[]): Map<number, CardBlockerSummary> {
  const blockedIds = new Map<number, Set<number>>();
  const blockingIds = new Map<number, Set<number>>();
  const entries = new Map<number, CardBlockerEntry[]>();
  const allCardIds = new Set<number>();

  for (const row of rows) {
    const cardId = Number(row.cardId);
    const otherId = Number(row.blockerId);
    const hidden = row.blockerVisible === false;

    if (row.direction === 'blocking') {
      // Не раскрываем количество скрытых задач, которые блокирует карточка.
      if (hidden) continue;
      allCardIds.add(cardId);
      let set = blockingIds.get(cardId);
      if (!set) {
        set = new Set<number>();
        blockingIds.set(cardId, set);
      }
      set.add(otherId);
      continue;
    }

    const cardProjectId = toProjectId(row.cardProjectId);
    const blockerProjectId = toProjectId(row.blockerProjectId);
    const crossProject = isCrossProjectBlocker(cardProjectId, blockerProjectId);

    // Скрытые задачи внутри того же проекта не раскрываем (прежнее правило RBAC).
    if (hidden && !crossProject) continue;

    allCardIds.add(cardId);
    let ids = blockedIds.get(cardId);
    if (!ids) {
      ids = new Set<number>();
      blockedIds.set(cardId, ids);
      entries.set(cardId, []);
    }
    if (ids.has(otherId)) continue;
    ids.add(otherId);

    if (hidden) {
      entries.get(cardId)!.push({
        id: 0,
        key: HIDDEN_CROSS_PROJECT_BLOCKER_KEY,
        title: HIDDEN_CROSS_PROJECT_BLOCKER_TITLE,
        projectId: null,
        projectName: null,
        crossProject: true,
        hidden: true,
      });
      continue;
    }

    const title = (row.blockerTitle ?? '').trim() || `#${otherId}`;
    if (crossProject) {
      entries.get(cardId)!.push({
        id: otherId,
        key: `AVA-${otherId}`,
        title,
        projectId: blockerProjectId,
        projectName: null,
        crossProject: true,
        hidden: false,
      });
    } else {
      entries.get(cardId)!.push({ id: otherId, key: `AVA-${otherId}`, title });
    }
  }

  const out = new Map<number, CardBlockerSummary>();
  for (const cardId of allCardIds) {
    const list = entries.get(cardId) ?? [];
    out.set(cardId, {
      blockedByCount: list.length,
      blockedByTitles: list.map((b) => b.title),
      blockedByKeys: list.map((b) => b.key),
      blockedBy: list,
      blockingCount: blockingIds.get(cardId)?.size ?? 0,
    });
  }
  return out;
}

/**
 * Одним пакетным запросом найти открытые блокирующие записи (включая маскированные
 * кросс-проектные блокеры из скрытых проектов, #432) и открытые задачи, которые
 * блокирует сама карточка (GitLab #155, #335).
 */
export async function queryCardBlockers(
  cardIds: readonly number[],
  acc: number,
  viewer?: Viewer,
  visibility?: ReadScope,
): Promise<Map<number, CardBlockerSummary>> {
  if (cardIds.length === 0) return new Map();
  const params: unknown[] = [acc, [...cardIds]];
  const readScope = viewer ? recordReadScopeSql(viewer, params, visibility) : '';
  const visibleExpr = readScope ? `(TRUE ${readScope})` : 'TRUE';
  const cardProj = taskProjectSql('card_r');
  const blockerProj = taskProjectSql('r');

  const { rows } = await pool.query<CardBlockerRow>(
    `SELECT b.direction AS "direction",
            b.card_id AS "cardId",
            b.other_id AS "blockerId",
            ${cardProj} AS "cardProjectId",
            ${blockerProj} AS "blockerProjectId",
            ${visibleExpr} AS "blockerVisible",
            CASE WHEN ${visibleExpr} THEN r.title ELSE NULL END AS "blockerTitle"
       FROM (
         SELECT 'blocked_by' AS direction, l.to_id AS card_id, l.from_id AS other_id
           FROM record_links l
          WHERE l.to_id = ANY($2::bigint[]) AND l.kind = 'blocks'
         UNION
         SELECT 'blocked_by' AS direction, l.from_id AS card_id, l.to_id AS other_id
           FROM record_links l
          WHERE l.from_id = ANY($2::bigint[]) AND l.kind = 'depends'
         UNION
         SELECT 'blocking' AS direction, l.from_id AS card_id, l.to_id AS other_id
           FROM record_links l
          WHERE l.from_id = ANY($2::bigint[]) AND l.kind = 'blocks'
         UNION
         SELECT 'blocking' AS direction, l.to_id AS card_id, l.from_id AS other_id
           FROM record_links l
          WHERE l.to_id = ANY($2::bigint[]) AND l.kind = 'depends'
       ) b
       JOIN records card_r ON card_r.id = b.card_id
                          AND card_r.account_id = $1
                          AND card_r.deleted_at IS NULL
       JOIN records r ON r.id = b.other_id
                     AND r.account_id = $1
                     AND r.deleted_at IS NULL
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE ${RECORD_OPEN_SQL}
        AND (
          ${visibleExpr}
          OR (
            b.direction = 'blocked_by'
            AND ${blockerProj} IS NOT NULL
            AND ${blockerProj} IS DISTINCT FROM ${cardProj}
          )
        )
      ORDER BY b.card_id, b.direction, b.other_id`,
    params,
  );

  const summary = summarizeCardBlockers(rows);
  if (summary.size === 0) return summary;

  // Ключи и названия проектов подтягиваем ТОЛЬКО для видимых блокеров:
  // скрытые кросс-проектные задачи остаются строго замаскированными.
  const visibleBlockerIds = [...summary.values()].flatMap((s) =>
    s.blockedBy.filter((b) => !b.hidden && b.id > 0).map((b) => b.id),
  );
  const crossProjectIds = [...new Set([...summary.values()].flatMap((s) =>
    s.blockedBy
      .filter((b) => b.crossProject && !b.hidden && b.projectId != null)
      .map((b) => b.projectId!),
  ))];

  const [projectKeys, projectTitles] = await Promise.all([
    visibleBlockerIds.length ? projectKeysOfRecords(visibleBlockerIds, acc) : Promise.resolve(new Map<number, string>()),
    crossProjectIds.length
      ? (viewer
        ? visibleProjectTitles(viewer, crossProjectIds)
        : pool.query<{ id: string; title: string }>(
          `SELECT id, title FROM records WHERE account_id = $1 AND id = ANY($2::bigint[]) AND deleted_at IS NULL`,
          [acc, crossProjectIds],
        ).then((res) => new Map(res.rows.map((r) => [Number(r.id), r.title]))))
      : Promise.resolve(new Map<number, string>()),
  ]);

  const keyOf = taskKeyFormatter(projectKeys);
  for (const [cardId, s] of summary) {
    const blockedBy = s.blockedBy.map((b) => {
      if (b.hidden) return b;
      const key = projectKeys.size > 0 ? keyOf(b.id) : b.key;
      if (!b.crossProject) return key === b.key ? b : { ...b, key };
      // Если сама запись проекта скрыта от смотрящего — не утекаем ни id, ни название проекта.
      const visibleName = b.projectId != null ? projectTitles.get(b.projectId) : undefined;
      return {
        ...b,
        key,
        projectId: visibleName !== undefined ? b.projectId : null,
        projectName: visibleName ?? null,
      };
    });
    summary.set(cardId, {
      ...s,
      blockedBy,
      blockedByKeys: blockedBy.map((b) => b.key),
      blockedByTitles: blockedBy.map((b) => b.title),
    });
  }
  return summary;
}

/**
 * Список рисков «Блокеры из других проектов» для карточки релиза (GitLab #432).
 * Возвращает null, если доска не является видимым релизом продукта.
 */
export async function readReleaseCrossProjectBlockers(
  viewer: Viewer,
  boardId: number,
): Promise<ReleaseCrossProjectBlockersResult | null> {
  if (viewer.isStaff === false) return null;
  return runWithActorPermissions(viewer.userId, async () => {
    const head = (await releaseHeads(viewer, { boardIds: [boardId] }))[0];
    if (!head) return null;

    const acc = await accountId();
    const pairs = await compositionOf([head], acc);
    const recordIds = [...new Set(pairs.map((p) => p.recordId))];
    if (!recordIds.length) {
      return { boardId, releaseId: head.id, count: 0, items: [] };
    }

    const params: unknown[] = [acc, recordIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
    const { rows: taskRows } = await pool.query<{
      id: string;
      title: string | null;
      projectId: string | null;
    }>(
      `SELECT r.id, r.title, ${taskProjectSql('r')} AS "projectId"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND r.id = ANY($2::bigint[])
          AND r.deleted_at IS NULL
          AND ${RECORD_OPEN_SQL}
          AND ${NOT_DUPLICATE_SQL}
          ${scope}
        ORDER BY r.id`,
      params,
    );

    if (!taskRows.length) {
      return { boardId, releaseId: head.id, count: 0, items: [] };
    }

    const openIds = taskRows.map((r) => Number(r.id));
    const visibility = await readScopeOf(viewer);
    const blockers = await queryCardBlockers(openIds, acc, viewer, visibility);

    const affectedTasks = taskRows.filter((t) =>
      (blockers.get(Number(t.id))?.blockedBy ?? []).some((b) => b.crossProject === true),
    );
    if (!affectedTasks.length) {
      return { boardId, releaseId: head.id, count: 0, items: [] };
    }

    const affectedIds = affectedTasks.map((t) => Number(t.id));
    const affectedProjectIds = affectedTasks.map((t) => toProjectId(t.projectId));
    const [taskKeys, taskProjectTitles] = await Promise.all([
      projectKeysOfRecords(affectedIds, acc),
      visibleProjectTitles(viewer, affectedProjectIds),
    ]);
    const taskKeyOf = taskKeyFormatter(taskKeys);

    const items: ReleaseCrossProjectBlockerRisk[] = [];
    for (const t of affectedTasks) {
      const taskId = Number(t.id);
      const taskProjectId = toProjectId(t.projectId);
      const visibleTaskProjName = taskProjectId != null ? taskProjectTitles.get(taskProjectId) : undefined;
      const summary = blockers.get(taskId);
      if (!summary) continue;

      for (const b of summary.blockedBy) {
        if (!b.crossProject) continue;
        const hidden = Boolean(b.hidden);
        items.push({
          taskId,
          taskKey: taskKeyOf(taskId),
          taskTitle: (t.title ?? '').trim() || `#${taskId}`,
          taskProjectId: visibleTaskProjName !== undefined ? taskProjectId : null,
          taskProjectName: visibleTaskProjName ?? null,
          blocker: {
            id: hidden ? null : b.id,
            key: hidden ? HIDDEN_CROSS_PROJECT_BLOCKER_KEY : b.key,
            title: hidden ? HIDDEN_CROSS_PROJECT_BLOCKER_TITLE : b.title,
            projectId: hidden ? null : (b.projectId ?? null),
            projectName: hidden ? null : (b.projectName ?? null),
            crossProject: true,
            hidden,
          },
        });
      }
    }

    return {
      boardId,
      releaseId: head.id,
      count: items.length,
      items,
    };
  });
}
